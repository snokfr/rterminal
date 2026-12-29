//! One terminal session: PTY input/output handles, exit state, and cleanup.

use portable_pty::{ChildKiller, MasterPty, PtySize};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

#[cfg(windows)]
use crate::pty_job::JobHandle;

const MAX_INPUT_BYTES: usize = 4 * 1024 * 1024;
const EXIT_FLUSH_TIMEOUT: Duration = Duration::from_secs(10);

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Default)]
struct ExitState {
    done: bool,
    code: Option<i32>,
}

pub struct PtySession {
    pub(crate) id: String,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    #[cfg(windows)]
    job: Mutex<Option<JobHandle>>,
    exited: AtomicBool,
    exit_state: Mutex<ExitState>,
    exit_cv: Condvar,
}

impl PtySession {
    pub fn new(
        id: String,
        master: Box<dyn MasterPty + Send>,
        writer: Box<dyn Write + Send>,
        killer: Box<dyn ChildKiller + Send + Sync>,
        #[cfg(windows)] job: Option<JobHandle>,
    ) -> Self {
        Self {
            id,
            master: Mutex::new(Some(master)),
            writer: Mutex::new(Some(writer)),
            killer: Mutex::new(Some(killer)),
            #[cfg(windows)]
            job: Mutex::new(job),
            exited: AtomicBool::new(false),
            exit_state: Mutex::new(ExitState::default()),
            exit_cv: Condvar::new(),
        }
    }

    pub fn write_input(&self, data: &[u8]) -> Result<(), String> {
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

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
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
    pub fn finish(&self, code: Option<i32>) {
        self.exited.store(true, Ordering::SeqCst);
        let mut state = lock(&self.exit_state);
        state.done = true;
        state.code = code;
        self.exit_cv.notify_all();
    }

    /// Wait (with a bound) until the child exit has been recorded.
    pub fn wait_for_exit(&self) -> Option<i32> {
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
                crate::pty_job::terminate(&job);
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
