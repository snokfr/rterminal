use crate::{launch, shells};
use std::path::Path;

pub const CANCELLED_MESSAGE: &str = "UAC prompt was cancelled. No elevated window was opened.";

#[cfg(windows)]
mod win {
    use super::*;
    use std::ffi::OsStr;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::path::PathBuf;
    use std::ptr;
    use uuid::Uuid;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_CANCELLED, HANDLE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Security::{
        AllocateAndInitializeSid, CheckTokenMembership, DuplicateToken, FreeSid,
        SecurityImpersonation, SECURITY_NT_AUTHORITY, TOKEN_DUPLICATE, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, OpenEventW, OpenProcessToken, SetEvent, TerminateProcess,
        WaitForMultipleObjects, EVENT_MODIFY_STATE,
    };
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    const SECURITY_BUILTIN_DOMAIN_RID: u32 = 0x0000_0020;
    const DOMAIN_ALIAS_RID_ADMINS: u32 = 0x0000_0220;

    const LAUNCH_FAILED_MESSAGE: &str =
        "The new window without administrator rights could not start.";
    const LAUNCH_TIMEOUT_MESSAGE: &str =
        "The new window without administrator rights did not report that it started in time.";
    const LAUNCH_READY_TIMEOUT_MS: u32 = 30_000;

    fn wide_null(value: &OsStr) -> Vec<u16> {
        value.encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Close a Win32 handle when it leaves scope, including every error path.
    struct OwnedHandle(HANDLE);

    impl OwnedHandle {
        fn create_event(name: &str) -> Self {
            let wide = wide_null(OsStr::new(name));
            Self(unsafe { CreateEventW(ptr::null(), 1, 0, wide.as_ptr()) })
        }

        fn open_event(name: &str) -> Self {
            let wide = wide_null(OsStr::new(name));
            Self(unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, wide.as_ptr()) })
        }

        fn is_valid(&self) -> bool {
            !self.0.is_null()
        }
    }

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    fn wait_error(waited: u32) -> Result<(), String> {
        if waited == WAIT_OBJECT_0 {
            Ok(())
        } else if waited == WAIT_OBJECT_0 + 1 {
            Err(LAUNCH_FAILED_MESSAGE.to_string())
        } else {
            Err(LAUNCH_TIMEOUT_MESSAGE.to_string())
        }
    }

    /// Check whether a token has an enabled Administrators group.
    ///
    /// Pass NULL to check the calling thread's effective token, or an impersonation
    /// token. This is the source of truth for the admin badge. It deliberately does not
    /// use `TokenElevation`: `runas /trustlevel:0x20000` can leave TokenElevation set on
    /// some Windows builds while disabling the Administrators group. That token has no
    /// administrator rights, so the window must show no-admin mode.
    fn token_has_effective_admin(token: HANDLE) -> bool {
        unsafe {
            let mut admins_sid = ptr::null_mut();
            if AllocateAndInitializeSid(
                &SECURITY_NT_AUTHORITY,
                2,
                SECURITY_BUILTIN_DOMAIN_RID,
                DOMAIN_ALIAS_RID_ADMINS,
                0,
                0,
                0,
                0,
                0,
                0,
                &mut admins_sid,
            ) == 0
            {
                return false;
            }
            let mut is_member = 0;
            let ok = CheckTokenMembership(token, admins_sid, &mut is_member);
            FreeSid(admins_sid);
            ok != 0 && is_member != 0
        }
    }

    pub fn is_elevated() -> bool {
        token_has_effective_admin(ptr::null_mut())
    }

    fn process_has_effective_admin(process: HANDLE) -> bool {
        unsafe {
            let mut token: HANDLE = ptr::null_mut();
            if OpenProcessToken(process, TOKEN_QUERY | TOKEN_DUPLICATE, &mut token) == 0 {
                return false;
            }
            // CheckTokenMembership needs an impersonation token when a handle is given.
            let mut impersonation: HANDLE = ptr::null_mut();
            let duplicated = DuplicateToken(token, SecurityImpersonation, &mut impersonation);
            CloseHandle(token);
            if duplicated == 0 {
                return false;
            }
            let effective = token_has_effective_admin(impersonation);
            CloseHandle(impersonation);
            effective
        }
    }

    /// Launch an executable through UAC with ShellExecuteExW and the "runas" verb.
    pub fn shell_execute_runas(executable: &Path, parameters: &str) -> Result<(), String> {
        let verb = wide_null(OsStr::new("runas"));
        let file = wide_null(executable.as_os_str());
        let params = wide_null(OsStr::new(parameters));

        unsafe {
            let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
            info.cbSize = size_of::<SHELLEXECUTEINFOW>() as u32;
            info.fMask = SEE_MASK_NOCLOSEPROCESS;
            info.lpVerb = verb.as_ptr();
            info.lpFile = file.as_ptr();
            info.lpParameters = params.as_ptr();
            info.nShow = SW_SHOWNORMAL;

            if ShellExecuteExW(&mut info) == 0 {
                let code = GetLastError();
                if code == ERROR_CANCELLED {
                    return Err(CANCELLED_MESSAGE.to_string());
                }
                return Err(format!(
                    "Windows could not open the elevated window (error {code})."
                ));
            }
            if !info.hProcess.is_null() {
                // On a PC with UAC disabled, the runas verb can return a process that
                // still has no administrator rights. Do not present that as success.
                if !process_has_effective_admin(info.hProcess) {
                    TerminateProcess(info.hProcess, 1);
                    CloseHandle(info.hProcess);
                    return Err(
                        "Windows did not open the new window with administrator rights."
                            .to_string(),
                    );
                }
                CloseHandle(info.hProcess);
            }
        }
        Ok(())
    }

    /// Start a new non-admin rterminal window through `runas.exe /trustlevel:0x20000`.
    /// This removes administrator rights without a password prompt. The child signals a
    /// per-launch ready or failed event; a timeout or early exit is reported as an error.
    pub fn runas_standard(executable: &Path, parameters: &str) -> Result<(), String> {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let launch_id = Uuid::new_v4().simple().to_string();
        let ready_event = OwnedHandle::create_event(&launch::launch_event_name(
            &launch_id,
            launch::LaunchOutcome::Ready,
        ));
        let failed_event = OwnedHandle::create_event(&launch::launch_event_name(
            &launch_id,
            launch::LaunchOutcome::Failed,
        ));
        if !ready_event.is_valid() || !failed_event.is_valid() {
            return Err(
                "Could not prepare the launch check for the window without administrator rights."
                    .to_string(),
            );
        }

        let runas = std::env::var_os("SystemRoot")
            .map(|root| PathBuf::from(root).join("System32").join("runas.exe"))
            .filter(|path| path.is_file())
            .unwrap_or_else(|| PathBuf::from("runas.exe"));
        let launch_parameters = format!(
            "{parameters} {}",
            launch::build_launch_event_arg(&launch_id)
        );
        let command_line = launch::build_runas_command_line(executable, &launch_parameters);
        let status = Command::new(&runas)
            .arg("/trustlevel:0x20000")
            .arg(&command_line)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| {
                format!(
                    "Could not run runas.exe to open a window without administrator rights: {e}"
                )
            })?;
        if !status.success() {
            let code = status
                .code()
                .map(|value| value.to_string())
                .unwrap_or_else(|| "unknown".to_string());
            return Err(format!(
                "runas.exe could not open a window without administrator rights (exit code {code})."
            ));
        }

        let handles = [ready_event.0, failed_event.0];
        let waited = unsafe {
            WaitForMultipleObjects(
                handles.len() as u32,
                handles.as_ptr(),
                0,
                LAUNCH_READY_TIMEOUT_MS,
            )
        };
        wait_error(waited)
    }

    /// Signal the ready or failed event created by the parent window, if present.
    pub fn signal_launch_event(launch_id: &str, outcome: launch::LaunchOutcome) {
        let event = OwnedHandle::open_event(&launch::launch_event_name(launch_id, outcome));
        if event.is_valid() {
            unsafe {
                SetEvent(event.0);
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn classifies_launch_handshake_waits() {
            assert_eq!(wait_error(WAIT_OBJECT_0), Ok(()));
            assert_eq!(
                wait_error(WAIT_OBJECT_0 + 1),
                Err(LAUNCH_FAILED_MESSAGE.to_string())
            );
            assert_eq!(wait_error(258), Err(LAUNCH_TIMEOUT_MESSAGE.to_string()));
            assert_eq!(
                wait_error(u32::MAX),
                Err(LAUNCH_TIMEOUT_MESSAGE.to_string())
            );
        }
    }
}

/// Launch a new rterminal window without administrator rights for the selected shell.
///
/// Uses `runas.exe /trustlevel:0x20000` so Windows removes administrator rights
/// from the child without a password prompt. The current process is never modified.
pub fn deelevate_to_standard(shell_id: &str, wsl_distro: Option<&str>) -> Result<(), String> {
    if !is_elevated() {
        return Err("This window already runs without administrator rights.".to_string());
    }
    let parameters = launch::build_standard_param_string(shell_id, wsl_distro)?;
    // Validate that the requested shell exists before starting another window.
    shells::resolve_launch(shell_id, wsl_distro)?;
    let executable = std::env::current_exe()
        .map_err(|e| format!("Could not locate the rterminal executable: {e}"))?;
    #[cfg(windows)]
    {
        win::runas_standard(&executable, &parameters)
    }
    #[cfg(not(windows))]
    {
        let _ = (&executable, &parameters);
        Err(
            "Opening a window without administrator rights is only available on Windows."
                .to_string(),
        )
    }
}

/// Launch a new elevated rterminal window for the selected shell.
///
/// The current process is never modified. The new process validates its own token.
pub fn elevate_to_admin(shell_id: &str, wsl_distro: Option<&str>) -> Result<(), String> {
    let parameters = launch::build_elevation_param_string(shell_id, wsl_distro)?;
    // Validate that the requested shell exists before showing a UAC prompt.
    shells::resolve_launch(shell_id, wsl_distro)?;
    let executable = std::env::current_exe()
        .map_err(|e| format!("Could not locate the rterminal executable: {e}"))?;
    #[cfg(windows)]
    {
        win::shell_execute_runas(&executable, &parameters)
    }
    #[cfg(not(windows))]
    {
        let _ = (&executable, &parameters);
        Err("Administrator launch is only available on Windows.".to_string())
    }
}

pub fn is_elevated() -> bool {
    #[cfg(windows)]
    {
        win::is_elevated()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Signal a parent window that launched this process through runas that the UI is up.
pub fn signal_launch_ready() {
    signal_launch_outcome(launch::LaunchOutcome::Ready);
}

/// Signal a parent window that launched this process that the UI failed to start.
pub fn signal_launch_failed() {
    signal_launch_outcome(launch::LaunchOutcome::Failed);
}

fn signal_launch_outcome(outcome: launch::LaunchOutcome) {
    #[cfg(windows)]
    {
        let args: Vec<String> = std::env::args().collect();
        if let Some(launch_id) = launch::parse_launch_event(&args) {
            win::signal_launch_event(&launch_id, outcome);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = outcome;
    }
}
