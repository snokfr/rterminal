//! PTY session registry, shell spawning, and output/exit event threads.

use crate::pty_batch::{take_batch, BATCH_DELAY, BATCH_MAX_BYTES};
use crate::pty_session::{lock, PtySession};
use crate::shells;
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use portable_pty::{native_pty_system, Child, CommandBuilder, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{ErrorKind, Read};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter};

pub const EVENT_OUTPUT: &str = "pty://output";
pub const EVENT_EXIT: &str = "pty://exit";

pub const MIN_COLS: u16 = 2;
pub const MAX_COLS: u16 = 500;
pub const MIN_ROWS: u16 = 1;
pub const MAX_ROWS: u16 = 300;
const READ_CHUNK_BYTES: usize = 16 * 1024;

#[derive(Clone, Serialize)]
struct OutputPayload {
    id: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct ExitPayload {
    id: String,
    code: Option<i32>,
}

pub fn is_valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Clamp valid sizes; a zero column or row count is rejected.
pub fn normalize_size(cols: u16, rows: u16) -> Option<(u16, u16)> {
    if cols == 0 || rows == 0 {
        return None;
    }
    Some((
        cols.clamp(MIN_COLS, MAX_COLS),
        rows.clamp(MIN_ROWS, MAX_ROWS),
    ))
}

#[derive(Default)]
pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, Arc<PtySession>>>>,
}

impl PtyManager {
    pub fn create(
        &self,
        app: &AppHandle,
        id: String,
        shell_id: &str,
        wsl_distro: Option<&str>,
        cols: u16,
        rows: u16,
    ) -> Result<(), String> {
        if !is_valid_session_id(&id) {
            return Err("Invalid session id.".to_string());
        }
        let (cols, rows) =
            normalize_size(cols, rows).ok_or_else(|| "Invalid terminal size.".to_string())?;
        if lock(&self.sessions).contains_key(&id) {
            return Err("A session with this id already exists.".to_string());
        }

        let launch = shells::resolve_launch(shell_id, wsl_distro)?;

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Could not create a pseudo terminal: {e}"))?;

        let mut command = CommandBuilder::new(&launch.program);
        command.args(&launch.args);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("TERM_PROGRAM", "rterminal");
        command.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
        if let Some(cwd) = &launch.cwd {
            command.cwd(cwd);
        }

        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|e| format!("Could not start {}: {e}", launch.program.display()))?;

        // The parent must not keep a slave handle open, or ConPTY never reports EOF.
        drop(pair.slave);

        let pid = child.process_id();
        #[cfg(windows)]
        let job = pid.and_then(crate::pty_job::create_for_process);
        let mut killer = child.clone_killer();

        let reader = match pair.master.try_clone_reader() {
            Ok(reader) => reader,
            Err(e) => {
                let _ = killer.kill();
                return Err(format!("Could not read from the shell: {e}"));
            }
        };
        let writer = match pair.master.take_writer() {
            Ok(writer) => writer,
            Err(e) => {
                let _ = killer.kill();
                return Err(format!("Could not write to the shell: {e}"));
            }
        };

        let session = Arc::new(PtySession::new(
            id.clone(),
            pair.master,
            writer,
            killer,
            #[cfg(windows)]
            job,
        ));

        // Re-check under the lock so two concurrent creates cannot use the same id.
        {
            let mut sessions = lock(&self.sessions);
            if sessions.contains_key(&id) {
                session.close();
                return Err("A session with this id already exists.".to_string());
            }
            sessions.insert(id.clone(), session.clone());
        }

        if let Err(err) = start_threads(
            app.clone(),
            session.clone(),
            child,
            reader,
            self.sessions.clone(),
        ) {
            lock(&self.sessions).remove(&id);
            session.finish(None);
            session.close();
            return Err(err);
        }

        Ok(())
    }

    pub fn write(&self, id: &str, data: &str) -> Result<(), String> {
        let session = self.get(id)?;
        session.write_input(data.as_bytes())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let (cols, rows) =
            normalize_size(cols, rows).ok_or_else(|| "Invalid terminal size.".to_string())?;
        let session = self.get(id)?;
        session.resize(cols, rows)
    }

    /// Idempotent: closing an unknown or already closed session is not an error.
    pub fn close(&self, id: &str) -> Result<(), String> {
        let existing = lock(&self.sessions).remove(id);
        if let Some(session) = existing {
            session.close();
        }
        Ok(())
    }

    pub fn close_all(&self) {
        let sessions: Vec<Arc<PtySession>> = {
            let mut guard = lock(&self.sessions);
            guard.drain().map(|(_, session)| session).collect()
        };
        for session in sessions {
            session.close();
        }
    }

    fn get(&self, id: &str) -> Result<Arc<PtySession>, String> {
        lock(&self.sessions)
            .get(id)
            .cloned()
            .ok_or_else(|| "Session not found.".to_string())
    }
}

fn start_threads(
    app: AppHandle,
    session: Arc<PtySession>,
    mut child: Box<dyn Child + Send + Sync>,
    mut reader: Box<dyn Read + Send>,
    sessions: Arc<Mutex<HashMap<String, Arc<PtySession>>>>,
) -> Result<(), String> {
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    let id = session.id.clone();

    let read_session = session.clone();
    thread::Builder::new()
        .name(format!("rt-read-{}", short_id(&id)))
        .spawn(move || {
            let mut buffer = [0u8; READ_CHUNK_BYTES];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(n) => {
                        if tx.send(buffer[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(err) if err.kind() == ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            drop(tx);
            // Keep the session handle alive so the master is not dropped early.
            let _keep_alive = &read_session;
        })
        .map_err(|e| format!("Could not start the terminal reader: {e}"))?;

    let emit_id = id.clone();
    let emit_app = app.clone();
    let emit_session = session.clone();
    let emit_sessions = sessions.clone();
    thread::Builder::new()
        .name(format!("rt-emit-{}", short_id(&emit_id)))
        .spawn(move || {
            while let Ok(first) = rx.recv() {
                for batch in take_batch(&rx, first, BATCH_DELAY, BATCH_MAX_BYTES) {
                    if batch.is_empty() {
                        continue;
                    }
                    let _ = emit_app.emit(
                        EVENT_OUTPUT,
                        OutputPayload {
                            id: emit_id.clone(),
                            data: STANDARD.encode(&batch),
                        },
                    );
                }
            }
            // The reader has finished. Let the waiter record the exit status so the
            // exit event is always delivered after the final output batch.
            let code = emit_session.wait_for_exit();
            let _ = emit_app.emit(
                EVENT_EXIT,
                ExitPayload {
                    id: emit_id.clone(),
                    code,
                },
            );
            // The exit event is out. Drop the manager's reference so ConPTY handles are
            // released while the tab stays open showing its final output.
            {
                let mut guard = lock(&emit_sessions);
                let same_session = guard
                    .get(&emit_id)
                    .is_some_and(|existing| Arc::ptr_eq(existing, &emit_session));
                if same_session {
                    guard.remove(&emit_id);
                }
            }
            emit_session.close();
        })
        .map_err(|e| format!("Could not start the terminal output stream: {e}"))?;

    let wait_session = session.clone();
    let wait_id = id;
    thread::Builder::new()
        .name(format!("rt-wait-{}", short_id(&wait_id)))
        .spawn(move || {
            let result = child.wait();
            let code = result.ok().map(|status| status.exit_code() as i32);
            wait_session.finish(code);
        })
        .map_err(|e| format!("Could not start the shell wait task: {e}"))?;

    Ok(())
}

fn short_id(id: &str) -> String {
    id.chars()
        .rev()
        .take(8)
        .collect::<String>()
        .chars()
        .rev()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_ids_are_strict() {
        assert!(is_valid_session_id(
            "tab-550e8400-e29b-41d4-a716-446655440000"
        ));
        assert!(is_valid_session_id("a_B-9"));
        assert!(!is_valid_session_id(""));
        assert!(!is_valid_session_id("has space"));
        assert!(!is_valid_session_id("bad;id"));
        assert!(!is_valid_session_id(&"x".repeat(65)));
    }

    #[test]
    fn sizes_are_clamped_and_zero_rejected() {
        assert_eq!(normalize_size(80, 24), Some((80, 24)));
        assert_eq!(normalize_size(0, 24), None);
        assert_eq!(normalize_size(80, 0), None);
        assert_eq!(normalize_size(1, 1), Some((MIN_COLS, MIN_ROWS)));
        assert_eq!(
            normalize_size(u16::MAX, u16::MAX),
            Some((MAX_COLS, MAX_ROWS))
        );
    }
}
