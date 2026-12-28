use crate::shells;
use std::path::Path;
use url::Url;

pub const CANCELLED_MESSAGE: &str = "UAC prompt was cancelled. No elevated window was opened.";

/// Accept only absolute HTTP(S) links with a host and no control characters.
pub fn validate_external_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 8192 {
        return Err("The link is empty or too long.".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("The link has invalid characters.".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "The link is not a valid URL.".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only HTTP and HTTPS links can be opened.".to_string());
    }
    if parsed.host_str().is_none() {
        return Err("The link has no host.".to_string());
    }
    Ok(parsed.to_string())
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::ffi::OsStr;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_CANCELLED, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, ShellExecuteW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    fn wide_null(value: &OsStr) -> Vec<u16> {
        value.encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Query the real Windows token. This is the only source of truth for the admin badge.
    pub fn is_elevated() -> bool {
        unsafe {
            let mut token: HANDLE = ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return false;
            }
            let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
            let mut returned: u32 = 0;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                (&mut elevation as *mut TOKEN_ELEVATION).cast(),
                size_of::<TOKEN_ELEVATION>() as u32,
                &mut returned,
            );
            CloseHandle(token);
            ok != 0 && elevation.TokenIsElevated != 0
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
                CloseHandle(info.hProcess);
            }
        }
        Ok(())
    }

    pub fn open_url(url: &str) -> Result<(), String> {
        let verb = wide_null(OsStr::new("open"));
        let target = wide_null(OsStr::new(url));
        unsafe {
            let result = ShellExecuteW(
                ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                ptr::null(),
                ptr::null(),
                SW_SHOWNORMAL,
            );
            // ShellExecuteW returns a value greater than 32 on success.
            if result as isize <= 32 {
                return Err("Windows could not open the link.".to_string());
            }
        }
        Ok(())
    }
}

/// Launch a new elevated rterminal window for the selected shell.
///
/// The current process is never modified. The new process validates its own token.
pub fn elevate_to_admin(shell_id: &str, wsl_distro: Option<&str>) -> Result<(), String> {
    let parameters = shells::build_elevation_param_string(shell_id, wsl_distro)?;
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

pub fn open_external_url(raw: &str) -> Result<(), String> {
    let url = validate_external_url(raw)?;
    #[cfg(windows)]
    {
        win::open_url(&url)
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err("Opening links is only available on Windows.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_http_and_https_links() {
        assert_eq!(
            validate_external_url("https://example.com/docs?q=1#top").unwrap(),
            "https://example.com/docs?q=1#top"
        );
        assert_eq!(
            validate_external_url("  http://localhost:8080/  ").unwrap(),
            "http://localhost:8080/"
        );
    }

    #[test]
    fn rejects_unsafe_or_invalid_links() {
        for bad in [
            "",
            "file:///C:/Windows/System32/cmd.exe",
            "javascript:alert(1)",
            "ms-settings:about",
            "cmd.exe /c calc",
            "https://example.com/\ncalc",
            "mailto:user@example.com",
            "https://",
            "not a url",
        ] {
            assert!(
                validate_external_url(bad).is_err(),
                "expected rejection for {bad:?}"
            );
        }
    }
}
