//! Opt-in loopback control API for background automation and UI checks.
//!
//! The API is disabled unless rterminal is started with `--control` or
//! `RTERMINAL_CONTROL=1`. It binds only to 127.0.0.1, requires a random bearer token,
//! rejects browser origins, and writes its connection details to a per-PID discovery
//! file under `%LOCALAPPDATA%\rterminal\control`.
//!
//! The API never calls SetForegroundWindow, SendInput, or moves the cursor. UI actions
//! run in the page through a Tauri event bridge. Screenshots use PrintWindow with
//! PW_RENDERFULLCONTENT, so the window does not need to be focused.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

pub const EVENT_REQUEST: &str = "control://request";

const API_VERSION: u32 = 1;
const ACTION_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 256 * 1024;
const ALLOWED_ACTIONS: &[&str] = &[
    "state",
    "terminal_text",
    "new_tab",
    "close_tab",
    "select_tab",
    "send_text",
    "shortcut",
    "search",
    "menu",
];

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `--control` always enables the API, including for an elevated test window.
/// `RTERMINAL_CONTROL=1` is ignored by elevated children spawned through rterminal's own
/// UAC relaunch (`--elevated`) so the control surface is never inherited across UAC.
pub fn control_requested(args: &[String], inherited_env: Option<&str>) -> bool {
    if args.iter().skip(1).any(|arg| arg == "--control") {
        return true;
    }
    if args.iter().skip(1).any(|arg| arg == "--elevated") {
        return false;
    }
    matches!(
        inherited_env
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "1" | "true" | "yes" | "on"
    )
}

pub fn control_dir() -> PathBuf {
    if let Some(dir) = env::var_os("RTERMINAL_CONTROL_DIR") {
        if !dir.is_empty() {
            return PathBuf::from(dir);
        }
    }
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        if !local.is_empty() {
            return PathBuf::from(local).join("rterminal").join("control");
        }
    }
    env::temp_dir().join("rterminal-control")
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ControlRequest {
    request_id: String,
    action: String,
    args: Value,
}

struct ControlResponse {
    ok: bool,
    data: Option<Value>,
    error: Option<String>,
}

struct ServerHandle {
    stop: Arc<AtomicBool>,
    discovery_path: PathBuf,
    join: Option<thread::JoinHandle<()>>,
}

#[derive(Deserialize)]
struct DiscoveryFile {
    app: String,
    pid: u32,
}

#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        ok != 0 && code == 259 // STILL_ACTIVE
    }
}

#[cfg(not(windows))]
fn process_alive(_pid: u32) -> bool {
    true
}

/// Remove discovery files left behind by crashed or killed instances.
fn prune_stale_discoveries(dir: &std::path::Path, own_pid: u32) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let Ok(contents) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(discovery) = serde_json::from_str::<DiscoveryFile>(&contents) else {
            continue;
        };
        if discovery.app == "rterminal" && discovery.pid != own_pid && !process_alive(discovery.pid)
        {
            let _ = fs::remove_file(&path);
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Discovery {
    app: &'static str,
    protocol: u32,
    version: String,
    pid: u32,
    port: u16,
    token: String,
    elevated: bool,
    title: String,
    started_at: u64,
}

pub struct ControlState {
    enabled: bool,
    token: String,
    pid: u32,
    elevated: bool,
    version: String,
    hwnd: Mutex<Option<isize>>,
    pending: Mutex<HashMap<u64, mpsc::Sender<ControlResponse>>>,
    next_id: AtomicU64,
    server: Mutex<Option<ServerHandle>>,
}

impl ControlState {
    pub fn new(enabled: bool, elevated: bool, version: &str) -> Self {
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        Self {
            enabled,
            token,
            pid: std::process::id(),
            elevated,
            version: version.to_string(),
            hwnd: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            server: Mutex::new(None),
        }
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    pub fn set_hwnd(&self, hwnd: Option<isize>) {
        *lock(&self.hwnd) = hwnd;
    }

    fn start_server(self: &Arc<Self>, app: AppHandle) -> Result<(), String> {
        let mut server_guard = lock(&self.server);
        if server_guard.is_some() {
            return Ok(());
        }
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|e| format!("Could not bind the control API to loopback: {e}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("Could not configure the control API listener: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Could not read the control API address: {e}"))?
            .port();

        let dir = control_dir();
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Could not create the control discovery folder: {e}"))?;
        prune_stale_discoveries(&dir, self.pid);
        let discovery_path = dir.join(format!("{}.json", self.pid));
        let discovery = Discovery {
            app: "rterminal",
            protocol: API_VERSION,
            version: self.version.clone(),
            pid: self.pid,
            port,
            token: self.token.clone(),
            elevated: self.elevated,
            title: if self.elevated {
                "rterminal - Administrator".to_string()
            } else {
                "rterminal".to_string()
            },
            started_at: now_ms(),
        };
        let bytes = serde_json::to_vec_pretty(&discovery)
            .map_err(|e| format!("Could not encode discovery: {e}"))?;
        fs::write(&discovery_path, bytes)
            .map_err(|e| format!("Could not write the control discovery file: {e}"))?;

        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = stop.clone();
        let state = self.clone();
        let discovery_for_thread = discovery_path.clone();
        let join = thread::Builder::new()
            .name("rt-control-accept".to_string())
            .spawn(move || {
                loop {
                    if stop_thread.load(Ordering::SeqCst) {
                        break;
                    }
                    match listener.accept() {
                        Ok((stream, _addr)) => {
                            let state = state.clone();
                            let app = app.clone();
                            let _ = thread::Builder::new()
                                .name("rt-control-conn".to_string())
                                .spawn(move || {
                                    let _ = handle_connection(stream, &state, &app);
                                });
                        }
                        Err(err) if err.kind() == ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(15));
                        }
                        Err(_) => thread::sleep(Duration::from_millis(25)),
                    }
                }
                let _ = fs::remove_file(&discovery_for_thread);
            })
            .map_err(|e| format!("Could not start the control API thread: {e}"))?;

        *server_guard = Some(ServerHandle {
            stop,
            discovery_path,
            join: Some(join),
        });
        Ok(())
    }

    /// Stop accepting requests and remove this instance's discovery file.
    pub fn stop_server(&self) {
        let handle = lock(&self.server).take();
        lock(&self.pending).clear();
        if let Some(mut handle) = handle {
            handle.stop.store(true, Ordering::SeqCst);
            let _ = fs::remove_file(&handle.discovery_path);
            if let Some(join) = handle.join.take() {
                let _ = join.join();
            }
        }
    }

    fn respond(
        &self,
        request_id: &str,
        ok: bool,
        data: Option<Value>,
        error: Option<String>,
    ) -> Result<(), String> {
        let seq: u64 = request_id
            .parse()
            .map_err(|_| "Invalid control request id.".to_string())?;
        let sender = lock(&self.pending)
            .remove(&seq)
            .ok_or_else(|| "Unknown or expired control request.".to_string())?;
        sender
            .send(ControlResponse { ok, data, error })
            .map_err(|_| "The control request already timed out.".to_string())
    }

    fn request_frontend(
        &self,
        app: &AppHandle,
        action: &str,
        args: Value,
    ) -> Result<Value, String> {
        let seq = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        lock(&self.pending).insert(seq, tx);
        let request = ControlRequest {
            request_id: seq.to_string(),
            action: action.to_string(),
            args,
        };
        if let Err(err) = app.emit(EVENT_REQUEST, request) {
            lock(&self.pending).remove(&seq);
            return Err(format!("Could not reach the app UI: {err}"));
        }
        match rx.recv_timeout(ACTION_TIMEOUT) {
            Ok(response) if response.ok => Ok(response.data.unwrap_or(Value::Null)),
            Ok(response) => Err(response
                .error
                .unwrap_or_else(|| "The action failed.".to_string())),
            Err(_) => {
                lock(&self.pending).remove(&seq);
                Err("The app UI did not answer the control request.".to_string())
            }
        }
    }

    fn health_value(&self) -> Value {
        json!({
            "ok": true,
            "app": "rterminal",
            "protocol": API_VERSION,
            "version": self.version,
            "pid": self.pid,
            "elevated": self.elevated,
        })
    }
}

// ---------------------------------------------------------------------------
// HTTP handling
// ---------------------------------------------------------------------------

struct HttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

fn header<'a>(req: &'a HttpRequest, name: &str) -> Option<&'a str> {
    req.headers.get(name).map(|value| value.as_str())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (left, right) in a.iter().zip(b.iter()) {
        diff |= left ^ right;
    }
    diff == 0
}

/// Consume a bounded amount of an oversized body before replying. Closing a socket with
/// unread request bytes makes Windows send a TCP reset, which hides the 413 response.
fn drain_request_body(stream: &mut TcpStream, buffered_body: usize, content_length: usize) {
    const MAX_DRAIN_BYTES: usize = 4 * 1024 * 1024;
    let target = content_length.min(MAX_DRAIN_BYTES);
    let mut remaining = target.saturating_sub(buffered_body);
    if remaining == 0 {
        return;
    }
    let _ = stream.set_read_timeout(Some(Duration::from_millis(750)));
    let mut temp = [0u8; 8192];
    while remaining > 0 {
        let want = remaining.min(temp.len());
        match stream.read(&mut temp[..want]) {
            Ok(0) => break,
            Ok(n) => remaining -= n,
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

fn read_http_request(stream: &mut TcpStream) -> Result<HttpRequest, (u16, String)> {
    let mut buffer: Vec<u8> = Vec::with_capacity(4096);
    let mut temp = [0u8; 4096];
    let header_end = loop {
        if let Some(position) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            break position;
        }
        if buffer.len() > MAX_HEADER_BYTES {
            return Err((400, "Request headers are too large.".to_string()));
        }
        match stream.read(&mut temp) {
            Ok(0) => {
                return Err((
                    400,
                    "The client closed the connection before sending a request.".to_string(),
                ))
            }
            Ok(n) => buffer.extend_from_slice(&temp[..n]),
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(err) => return Err((400, format!("Could not read the request: {err}"))),
        }
    };

    let head = String::from_utf8_lossy(&buffer[..header_end]).into_owned();
    let mut lines = head.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| (400, "Missing request line.".to_string()))?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| (400, "Missing HTTP method.".to_string()))?
        .to_ascii_uppercase();
    let target = parts
        .next()
        .ok_or_else(|| (400, "Missing request path.".to_string()))?;
    let path = target.split('?').next().unwrap_or(target).to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }

    let content_length = header_from_map(&headers, "content-length")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_BODY_BYTES {
        let buffered_body = buffer.len().saturating_sub(header_end + 4);
        drain_request_body(stream, buffered_body, content_length);
        return Err((
            413,
            format!("Request body is too large (limit {MAX_BODY_BYTES} bytes)."),
        ));
    }
    let mut body = buffer[header_end + 4..].to_vec();
    while body.len() < content_length {
        match stream.read(&mut temp) {
            Ok(0) => return Err((400, "Request body ended early.".to_string())),
            Ok(n) => body.extend_from_slice(&temp[..n]),
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(err) => return Err((400, format!("Could not read the request body: {err}"))),
        }
    }
    body.truncate(content_length);

    Ok(HttpRequest {
        method,
        path,
        headers,
        body,
    })
}

fn header_from_map<'a>(headers: &'a HashMap<String, String>, name: &str) -> Option<&'a str> {
    headers.get(name).map(|value| value.as_str())
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "Response",
    }
}

fn write_http(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\n\r\n",
        reason_phrase(status),
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

fn write_json(stream: &mut TcpStream, status: u16, body: &Value) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(body)
        .unwrap_or_else(|_| b"{\"ok\":false,\"error\":\"Serialization failed.\"}".to_vec());
    write_http(stream, status, "application/json; charset=utf-8", &bytes)
}

fn handle_connection(
    mut stream: TcpStream,
    state: &Arc<ControlState>,
    app: &AppHandle,
) -> std::io::Result<()> {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));

    let request = match read_http_request(&mut stream) {
        Ok(request) => request,
        Err((status, message)) => {
            let _ = write_json(
                &mut stream,
                status,
                &json!({ "ok": false, "error": message }),
            );
            return Ok(());
        }
    };

    // Reject browser-originated requests (CSRF/DNS rebinding) and non-loopback Host headers.
    let host_ok = header(&request, "host")
        .map(|host| {
            let host = host.to_ascii_lowercase();
            host.starts_with("127.0.0.1:")
                || host == "127.0.0.1"
                || host.starts_with("localhost:")
                || host == "localhost"
        })
        .unwrap_or(false);
    if !host_ok || header(&request, "origin").is_some() {
        let _ = write_json(
            &mut stream,
            403,
            &json!({ "ok": false, "error": "Forbidden." }),
        );
        return Ok(());
    }

    let authorized = header(&request, "authorization")
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(|token| constant_time_eq(token.as_bytes(), state.token.as_bytes()))
        .unwrap_or(false);
    if !authorized {
        let _ = write_json(
            &mut stream,
            401,
            &json!({ "ok": false, "error": "Unauthorized." }),
        );
        return Ok(());
    }

    match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/v1/health") => {
            write_json(&mut stream, 200, &state.health_value())?;
        }
        ("GET", "/v1/state") => match state.request_frontend(app, "state", json!({})) {
            Ok(data) => {
                let window = capture::window_info(*lock(&state.hwnd));
                let mut payload = match data {
                    Value::Object(map) => Value::Object(map),
                    other => json!({ "state": other }),
                };
                if let Some(object) = payload.as_object_mut() {
                    object.insert("window".to_string(), window);
                    object.insert(
                        "control".to_string(),
                        json!({
                            "enabled": true,
                            "apiVersion": API_VERSION,
                            "pid": state.pid,
                            "elevated": state.elevated,
                            "transport": "loopback-http",
                        }),
                    );
                }
                write_json(&mut stream, 200, &json!({ "ok": true, "data": payload }))?;
            }
            Err(message) => {
                write_json(&mut stream, 503, &json!({ "ok": false, "error": message }))?;
            }
        },
        ("GET", "/v1/screenshot") => {
            let hwnd = *lock(&state.hwnd);
            match capture::capture_png(hwnd) {
                Ok(png) => write_http(&mut stream, 200, "image/png", &png)?,
                Err(message) => {
                    write_json(&mut stream, 409, &json!({ "ok": false, "error": message }))?;
                }
            }
        }
        ("POST", "/v1/action") => {
            let parsed: Value = match serde_json::from_slice(&request.body) {
                Ok(value) => value,
                Err(_) => {
                    write_json(
                        &mut stream,
                        400,
                        &json!({ "ok": false, "error": "The request body must be valid JSON." }),
                    )?;
                    return Ok(());
                }
            };
            let action = match parsed.get("action").and_then(|value| value.as_str()) {
                Some(action) => action,
                None => {
                    write_json(
                        &mut stream,
                        400,
                        &json!({ "ok": false, "error": "Missing action." }),
                    )?;
                    return Ok(());
                }
            };
            if !ALLOWED_ACTIONS.contains(&action) {
                write_json(
                    &mut stream,
                    400,
                    &json!({ "ok": false, "error": format!("Unknown action: {action}") }),
                )?;
                return Ok(());
            }
            let args = parsed.get("args").cloned().unwrap_or_else(|| json!({}));
            match state.request_frontend(app, action, args) {
                Ok(data) => {
                    write_json(&mut stream, 200, &json!({ "ok": true, "data": data }))?;
                }
                Err(message) => {
                    write_json(&mut stream, 200, &json!({ "ok": false, "error": message }))?;
                }
            }
        }
        (_, "/v1/health" | "/v1/state" | "/v1/screenshot" | "/v1/action") => {
            write_json(
                &mut stream,
                405,
                &json!({ "ok": false, "error": "Method not allowed." }),
            )?;
        }
        _ => {
            write_json(
                &mut stream,
                404,
                &json!({ "ok": false, "error": "Not found." }),
            )?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Offscreen window capture (no focus changes)
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod capture {
    use super::*;
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::Storage::Xps::PrintWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClientRect, IsIconic, IsWindowVisible, IsZoomed,
    };

    // Render the full window content, including DirectComposition/WebView2 surfaces.
    const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;

    pub fn window_info(hwnd_raw: Option<isize>) -> Value {
        let Some(raw) = hwnd_raw else {
            return Value::Null;
        };
        let hwnd = raw as HWND;
        unsafe {
            let mut rect: RECT = std::mem::zeroed();
            if GetClientRect(hwnd, &mut rect) == 0 {
                return Value::Null;
            }
            json!({
                "width": rect.right - rect.left,
                "height": rect.bottom - rect.top,
                "visible": IsWindowVisible(hwnd) != 0,
                "minimized": IsIconic(hwnd) != 0,
                "maximized": IsZoomed(hwnd) != 0,
            })
        }
    }

    pub fn capture_png(hwnd_raw: Option<isize>) -> Result<Vec<u8>, String> {
        let raw = hwnd_raw.ok_or_else(|| "The main window handle is not available.".to_string())?;
        let hwnd = raw as HWND;
        unsafe {
            if IsIconic(hwnd) != 0 {
                return Err(
                    "The window is minimized. Restore it before taking a screenshot.".to_string(),
                );
            }
            let mut rect: RECT = std::mem::zeroed();
            if GetClientRect(hwnd, &mut rect) == 0 {
                return Err("Could not measure the window.".to_string());
            }
            let width = rect.right - rect.left;
            let height = rect.bottom - rect.top;
            if width <= 0 || height <= 0 {
                return Err("The window has no drawable area.".to_string());
            }

            let screen_dc = GetDC(ptr::null_mut());
            if screen_dc.is_null() {
                return Err("Could not access the screen device context.".to_string());
            }
            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_null() {
                ReleaseDC(ptr::null_mut(), screen_dc);
                return Err("Could not create a capture device context.".to_string());
            }
            let bitmap = CreateCompatibleBitmap(screen_dc, width, height);
            if bitmap.is_null() {
                DeleteDC(mem_dc);
                ReleaseDC(ptr::null_mut(), screen_dc);
                return Err("Could not create a capture bitmap.".to_string());
            }

            let old = SelectObject(mem_dc, bitmap);
            let printed = PrintWindow(hwnd, mem_dc, PW_RENDERFULLCONTENT);

            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = width;
            // Negative height requests a top-down bitmap.
            info.bmiHeader.biHeight = -height;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            info.bmiHeader.biCompression = BI_RGB;

            let mut bgra = vec![0u8; (width as usize) * (height as usize) * 4];
            let lines = GetDIBits(
                mem_dc,
                bitmap,
                0,
                height as u32,
                bgra.as_mut_ptr().cast::<c_void>(),
                &mut info,
                DIB_RGB_COLORS,
            );

            SelectObject(mem_dc, old);
            DeleteObject(bitmap);
            DeleteDC(mem_dc);
            ReleaseDC(ptr::null_mut(), screen_dc);

            if printed == 0 {
                return Err("Windows could not capture the window content.".to_string());
            }
            if lines == 0 {
                return Err("Could not read the captured pixels.".to_string());
            }

            let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
            for pixel in bgra.chunks_exact(4) {
                rgb.push(pixel[2]);
                rgb.push(pixel[1]);
                rgb.push(pixel[0]);
            }
            encode_png(width as u32, height as u32, &rgb)
        }
    }

    fn encode_png(width: u32, height: u32, rgb: &[u8]) -> Result<Vec<u8>, String> {
        let mut output = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut output, width, height);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder
                .write_header()
                .map_err(|e| format!("Could not write the PNG header: {e}"))?;
            writer
                .write_image_data(rgb)
                .map_err(|e| format!("Could not encode the PNG: {e}"))?;
        }
        Ok(output)
    }
}

#[cfg(not(windows))]
mod capture {
    use super::*;

    pub fn window_info(_hwnd: Option<isize>) -> Value {
        Value::Null
    }

    pub fn capture_png(_hwnd: Option<isize>) -> Result<Vec<u8>, String> {
        Err("Screenshots are only available on Windows.".to_string())
    }
}

// ---------------------------------------------------------------------------
// Tauri integration
// ---------------------------------------------------------------------------

pub fn create_state(elevated: bool, version: &str) -> Arc<ControlState> {
    let args: Vec<String> = env::args().collect();
    let env_value = env::var("RTERMINAL_CONTROL").ok();
    let enabled = control_requested(&args, env_value.as_deref());
    Arc::new(ControlState::new(enabled, elevated, version))
}

pub fn start(state: &Arc<ControlState>, app: AppHandle) -> Result<bool, String> {
    if !state.enabled {
        return Ok(false);
    }
    state.start_server(app)?;
    Ok(true)
}

pub fn respond(
    state: &ControlState,
    request_id: &str,
    ok: bool,
    data: Option<Value>,
    error: Option<String>,
) -> Result<(), String> {
    state.respond(request_id, ok, data, error)
}

pub fn stop(state: &ControlState) {
    state.stop_server();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flag_enables_even_when_elevated() {
        let args = vec![
            "rterminal.exe".to_string(),
            "--elevated".to_string(),
            "--control".to_string(),
        ];
        assert!(control_requested(&args, None));
    }

    #[test]
    fn env_does_not_leak_into_elevated_relaunch() {
        let args = vec![
            "rterminal.exe".to_string(),
            "--elevated".to_string(),
            "--shell=powershell".to_string(),
        ];
        assert!(!control_requested(&args, Some("1")));
    }

    #[test]
    fn env_enables_normal_launch() {
        let args = vec!["rterminal.exe".to_string()];
        assert!(control_requested(&args, Some("1")));
        assert!(control_requested(&args, Some("true")));
        assert!(!control_requested(&args, Some("0")));
        assert!(!control_requested(&args, None));
    }

    #[test]
    fn token_comparison_is_exact() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
    }
}
