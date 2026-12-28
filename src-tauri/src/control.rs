//! Opt-in loopback control API lifecycle for background automation and UI checks.
//!
//! The API is disabled unless rterminal is started with `--control` or
//! `RTERMINAL_CONTROL=1`. This module owns state, discovery, the accept loop, and the
//! bridge to the page. HTTP parsing/routing lives in `crate::http`; Win32 capture lives
//! in `crate::capture`. Nothing here calls `SetForegroundWindow` or `SendInput`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::ErrorKind;
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

pub(crate) const EVENT_REQUEST: &str = "control://request";
pub(crate) const API_VERSION: u32 = 1;
pub(crate) const MAX_HEADER_BYTES: usize = 64 * 1024;
pub(crate) const MAX_BODY_BYTES: usize = 256 * 1024;
pub(crate) const ALLOWED_ACTIONS: &[&str] = &[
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

const ACTION_TIMEOUT: Duration = Duration::from_secs(8);

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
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
    pub(crate) token: String,
    pub(crate) pid: u32,
    pub(crate) elevated: bool,
    version: String,
    pub(crate) hwnd: Mutex<Option<isize>>,
    pending: Mutex<HashMap<u64, mpsc::Sender<ControlResponse>>>,
    next_id: AtomicU64,
    server: Mutex<Option<ServerHandle>>,
}

impl ControlState {
    pub fn new(enabled: bool, elevated: bool, version: &str) -> Self {
        // 256 bits of randomness from two UUIDv4 values, encoded as hex.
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
        let discovery_for_error = discovery_path.clone();
        let thread_name = "rt-control-accept".to_string();
        let join = match thread::Builder::new().name(thread_name).spawn(move || {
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
                                let _ = crate::http::handle_connection(stream, &state, &app);
                            });
                    }
                    Err(err) if err.kind() == ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(15));
                    }
                    Err(_) => thread::sleep(Duration::from_millis(25)),
                }
            }
            let _ = fs::remove_file(&discovery_for_thread);
        }) {
            Ok(join) => join,
            Err(err) => {
                let _ = fs::remove_file(&discovery_for_error);
                return Err(format!("Could not start the control API thread: {err}"));
            }
        };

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

    /// Ask the page to run one action and wait (bounded) for its reply.
    pub(crate) fn request_frontend(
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

    pub(crate) fn health_value(&self) -> Value {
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
    fn token_is_256_bits_of_hex() {
        let state = ControlState::new(true, false, "0.1.0");
        assert_eq!(state.token.len(), 64);
        assert!(state.token.chars().all(|c| c.is_ascii_hexdigit()));
        let other = ControlState::new(true, false, "0.1.0");
        assert_ne!(state.token, other.token);
    }
}
