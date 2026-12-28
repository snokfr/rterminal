//! Loopback HTTP transport, request parsing, authentication, and routing for the
//! opt-in control API. The server binds only to 127.0.0.1 and requires a bearer token.

use crate::capture;
use crate::control::{
    lock, ControlState, ALLOWED_ACTIONS, API_VERSION, MAX_BODY_BYTES, MAX_HEADER_BYTES,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::net::TcpStream;
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;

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

/// Accept loopback Host values only and reject any browser Origin header.
fn request_allowed(host: Option<&str>, origin: Option<&str>) -> bool {
    if origin.is_some() {
        return false;
    }
    host.map(|host| {
        let host = host.to_ascii_lowercase();
        host.starts_with("127.0.0.1:")
            || host == "127.0.0.1"
            || host.starts_with("localhost:")
            || host == "localhost"
    })
    .unwrap_or(false)
}

fn authorized(header_value: Option<&str>, token: &str) -> bool {
    header_value
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(|candidate| constant_time_eq(candidate.as_bytes(), token.as_bytes()))
        .unwrap_or(false)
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

    let content_length = headers
        .get("content-length")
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

/// Handle one connection: parse, authenticate, route, and close.
pub(crate) fn handle_connection(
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
    if !request_allowed(header(&request, "host"), header(&request, "origin")) {
        let _ = write_json(
            &mut stream,
            403,
            &json!({ "ok": false, "error": "Forbidden." }),
        );
        return Ok(());
    }

    if !authorized(header(&request, "authorization"), &state.token) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;
    use std::thread;

    fn tcp_pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let client = TcpStream::connect(addr).unwrap();
        let (server, _) = listener.accept().unwrap();
        (client, server)
    }

    #[test]
    fn host_and_origin_checks_reject_browsers() {
        assert!(request_allowed(Some("127.0.0.1:4321"), None));
        assert!(request_allowed(Some("LOCALHOST:4321"), None));
        assert!(!request_allowed(Some("evil.example:4321"), None));
        assert!(!request_allowed(None, None));
        assert!(!request_allowed(
            Some("127.0.0.1:4321"),
            Some("https://evil.example")
        ));
        assert!(!request_allowed(Some("127.0.0.1:4321"), Some("null")));
    }

    #[test]
    fn bearer_auth_requires_exact_token() {
        let token = "secret-token";
        assert!(authorized(Some("Bearer secret-token"), token));
        assert!(!authorized(Some("Bearer secret-tokeN"), token));
        assert!(!authorized(Some("Bearer secret-token-extra"), token));
        assert!(!authorized(Some("Basic secret-token"), token));
        assert!(!authorized(None, token));
    }

    #[test]
    fn token_comparison_is_exact() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
    }

    #[test]
    fn oversized_body_gets_413_json_instead_of_reset() {
        let (mut client, server) = tcp_pair();
        let server_thread = thread::spawn(move || {
            let mut stream = server;
            let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
            let response = match read_http_request(&mut stream) {
                Ok(_) => (200, "unexpected success".to_string()),
                Err((status, message)) => (status, message),
            };
            write_json(
                &mut stream,
                413,
                &json!({ "ok": false, "error": response.1 }),
            )
            .unwrap();
            response.0
        });

        let body = format!(
            "{{\"action\":\"state\",\"pad\":\"{}\"}}",
            "x".repeat(270_000)
        );
        let head = format!(
            "POST /v1/action HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: {}\r\n\r\n",
            body.len()
        );
        client.write_all(head.as_bytes()).unwrap();
        client.write_all(body.as_bytes()).unwrap();
        client.shutdown(std::net::Shutdown::Write).unwrap();

        let mut response = String::new();
        client.read_to_string(&mut response).unwrap();
        assert_eq!(server_thread.join().unwrap(), 413);
        assert!(
            response.starts_with("HTTP/1.1 413 Payload Too Large"),
            "{response}"
        );
        assert!(response.contains("\"ok\":false"), "{response}");
        assert!(response.contains("too large"), "{response}");
    }

    #[test]
    fn small_request_parses_method_path_headers_and_body() {
        let (mut client, mut server) = tcp_pair();
        let request = b"POST /v1/action?ignored=1 HTTP/1.1\r\nHost: 127.0.0.1:9\r\nContent-Length: 2\r\n\r\n{}";
        client.write_all(request).unwrap();
        client.shutdown(std::net::Shutdown::Write).unwrap();
        let parsed = read_http_request(&mut server).unwrap();
        assert_eq!(parsed.method, "POST");
        assert_eq!(parsed.path, "/v1/action");
        assert_eq!(header(&parsed, "host"), Some("127.0.0.1:9"));
        assert_eq!(parsed.body, b"{}");
    }
}
