use crate::shells;
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const EVENT_OUTPUT: &str = "pty://output";
pub const EVENT_EXIT: &str = "pty://exit";

/// Low latency flush window for small chunks; large bursts flush earlier at the byte cap.
pub const BATCH_DELAY: Duration = Duration::from_millis(4);
pub const BATCH_MAX_BYTES: usize = 48 * 1024;

pub const MIN_COLS: u16 = 2;
pub const MAX_COLS: u16 = 500;
pub const MIN_ROWS: u16 = 1;
pub const MAX_ROWS: u16 = 300;
const READ_CHUNK_BYTES: usize = 16 * 1024;
const MAX_INPUT_BYTES: usize = 4 * 1024 * 1024;
const EXIT_FLUSH_TIMEOUT: Duration = Duration::from_secs(10);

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

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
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

/// Collect a burst of output into batches capped at `max_bytes` with at most `delay` wait.
///
/// The first chunk is already available when this is called. More ready chunks are pulled
/// until the byte cap is reached or the short deadline expires. Remaining bytes that do
/// not fit are returned in later batches, in order.
pub fn take_batch(
    rx: &mpsc::Receiver<Vec<u8>>,
    first: Vec<u8>,
    delay: Duration,
    max_bytes: usize,
) -> Vec<Vec<u8>> {
    let max_bytes = max_bytes.max(1);
    let mut batches: Vec<Vec<u8>> = Vec::new();
    let mut pending: Vec<u8> = first;
    let deadline = Instant::now() + delay;

    loop {
        // Emit full batches immediately; an overflow chunk is split without waiting.
        if pending.len() >= max_bytes {
            batches.push(pending.drain(..max_bytes).collect());
            continue;
        }
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        match rx.recv_timeout(deadline - now) {
            Ok(chunk) => {
                pending.extend_from_slice(&chunk);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => break,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                // Drain everything that is left in pending, then stop.
                while pending.len() >= max_bytes {
                    batches.push(pending.drain(..max_bytes).collect());
                }
                if !pending.is_empty() {
                    batches.push(pending);
                }
                return batches;
            }
        }
    }

    if !pending.is_empty() {
        batches.push(pending);
    }
    batches
}

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };

    /// Owns a Job Object configured to kill all assigned processes when the handle closes.
    pub struct JobHandle(HANDLE);

    // The handle is only used with thread-safe kernel calls.
    unsafe impl Send for JobHandle {}
    unsafe impl Sync for JobHandle {}

    impl Drop for JobHandle {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    /// Put a freshly spawned shell into its own job so descendants die with the tab.
    pub fn create_for_process(pid: u32) -> Option<JobHandle> {
        unsafe {
            let job = CreateJobObjectW(ptr::null(), ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast::<c_void>(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if configured == 0 {
                CloseHandle(job);
                return None;
            }
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                CloseHandle(job);
                return None;
            }
            let assigned = AssignProcessToJobObject(job, process);
            CloseHandle(process);
            if assigned == 0 {
                CloseHandle(job);
                return None;
            }
            Some(JobHandle(job))
        }
    }

    pub fn terminate(job: &JobHandle) {
        unsafe {
            let _ = TerminateJobObject(job.0, 1);
        }
    }
}

#[derive(Default)]
struct ExitState {
    done: bool,
    code: Option<i32>,
}

pub struct PtySession {
    id: String,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    #[cfg(windows)]
    job: Mutex<Option<win_job::JobHandle>>,
    exited: AtomicBool,
    exit_state: Mutex<ExitState>,
    exit_cv: Condvar,
}

impl PtySession {
    fn write_input(&self, data: &[u8]) -> Result<(), String> {
        if data.is_empty() {
            return Ok(());
        }
        if data.len() > MAX_INPUT_BYTES {
            return Err("The input is too large to send to the shell.".to_string());
        }
        if self.exited.load(Ordering::SeqCst) {
            return Err("This session has ended.".to_string());
        }
        let mut guard = lock(&self.writer);
        let writer = guard
            .as_mut()
            .ok_or_else(|| "This session has ended.".to_string())?;
        writer
            .write_all(data)
            .map_err(|e| format!("Could not write to the shell: {e}"))
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        if self.exited.load(Ordering::SeqCst) {
            return Err("This session has ended.".to_string());
        }
        let guard = lock(&self.master);
        let master = guard
            .as_ref()
            .ok_or_else(|| "This session has ended.".to_string())?;
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Could not resize the terminal: {e}"))
    }

    /// Mark the child as finished and wake the emitter so it can send the exit event.
    fn finish(&self, code: Option<i32>) {
        self.exited.store(true, Ordering::SeqCst);
        let mut state = lock(&self.exit_state);
        state.done = true;
        state.code = code;
        self.exit_cv.notify_all();
    }

    /// Wait (with a bound) until the child exit has been recorded.
    fn wait_for_exit(&self) -> Option<i32> {
        let deadline = Instant::now() + EXIT_FLUSH_TIMEOUT;
        let mut state = lock(&self.exit_state);
        loop {
            if state.done {
                return state.code;
            }
            let now = Instant::now();
            if now >= deadline {
                return None;
            }
            let (next, _) = self
                .exit_cv
                .wait_timeout(state, deadline - now)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            state = next;
        }
    }

    /// Kill the shell and its process tree, close PTY handles, and release resources.
    pub fn close(&self) {
        self.exited.store(true, Ordering::SeqCst);
        #[cfg(windows)]
        {
            let mut guard = lock(&self.job);
            if let Some(job) = guard.take() {
                win_job::terminate(&job);
                // Dropping the handle also terminates anything still assigned to the job.
            }
        }
        {
            let mut guard = lock(&self.killer);
            if let Some(killer) = guard.as_mut() {
                let _ = killer.kill();
            }
            guard.take();
        }
        // Dropping the writer and master closes ConPTY, which unblocks the reader thread.
        lock(&self.writer).take();
        lock(&self.master).take();
    }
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
        let job = pid.and_then(win_job::create_for_process);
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

        let session = Arc::new(PtySession {
            id: id.clone(),
            master: Mutex::new(Some(pair.master)),
            writer: Mutex::new(Some(writer)),
            killer: Mutex::new(Some(killer)),
            #[cfg(windows)]
            job: Mutex::new(job),
            exited: AtomicBool::new(false),
            exit_state: Mutex::new(ExitState::default()),
            exit_cv: Condvar::new(),
        });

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

    let _ = &session;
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

    #[test]
    fn batch_keeps_order_and_respects_byte_cap() {
        let (tx, rx) = mpsc::channel();
        for byte in 1u8..=10 {
            tx.send(vec![byte; 4]).unwrap();
        }
        drop(tx);
        let batches = take_batch(&rx, vec![0u8; 4], Duration::from_millis(50), 16);
        let flat: Vec<u8> = batches.iter().flatten().copied().collect();
        assert_eq!(flat.len(), 44);
        assert!(batches.iter().all(|batch| batch.len() <= 16));
        assert!(batches.len() >= 3);
        let mut expected = vec![0u8; 4];
        for byte in 1u8..=10 {
            expected.extend(vec![byte; 4]);
        }
        assert_eq!(flat, expected);
    }

    #[test]
    fn batch_returns_single_small_chunk_without_waiting_for_more() {
        let (_tx, rx) = mpsc::channel();
        let batches = take_batch(
            &rx,
            b"hello".to_vec(),
            Duration::from_millis(2),
            BATCH_MAX_BYTES,
        );
        assert_eq!(batches, vec![b"hello".to_vec()]);
    }

    #[test]
    fn batch_splits_oversized_first_chunk() {
        let (_tx, rx) = mpsc::channel();
        let first = vec![7u8; 100];
        let batches = take_batch(&rx, first.clone(), Duration::from_millis(2), 30);
        let flat: Vec<u8> = batches.iter().flatten().copied().collect();
        assert_eq!(flat, first);
        assert_eq!(
            batches.iter().map(|b| b.len()).collect::<Vec<_>>(),
            vec![30, 30, 30, 10]
        );
    }
}
