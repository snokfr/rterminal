//! External HTTP(S) link validation and opening.

use url::Url;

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
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    fn wide_null(value: &OsStr) -> Vec<u16> {
        value.encode_wide().chain(std::iter::once(0)).collect()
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
