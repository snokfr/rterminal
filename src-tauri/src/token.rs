//! Process token checks: effective administrator membership and integrity level.

#[cfg(windows)]
mod win {
    use std::mem::size_of;
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE};
    use windows_sys::Win32::Security::{
        AllocateAndInitializeSid, CheckTokenMembership, CreateWellKnownSid, DuplicateToken,
        FreeSid, GetLengthSid, GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation,
        SecurityImpersonation, SetTokenInformation, TokenIntegrityLevel, WinMediumLabelSid,
        SECURITY_MAX_SID_SIZE, SECURITY_NT_AUTHORITY, SID_AND_ATTRIBUTES, TOKEN_ADJUST_DEFAULT,
        TOKEN_DUPLICATE, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    const SECURITY_BUILTIN_DOMAIN_RID: u32 = 0x0000_0020;
    const DOMAIN_ALIAS_RID_ADMINS: u32 = 0x0000_0220;
    const SE_GROUP_INTEGRITY: u32 = 0x0000_0020;
    const SECURITY_MANDATORY_MEDIUM_RID: u32 = 0x0000_2000;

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

    pub fn process_has_effective_admin(process: HANDLE) -> bool {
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

    fn token_integrity_rid(token: HANDLE) -> Option<u32> {
        unsafe {
            let mut needed: u32 = 0;
            GetTokenInformation(token, TokenIntegrityLevel, ptr::null_mut(), 0, &mut needed);
            if needed == 0 {
                return None;
            }
            let mut buffer = vec![0u64; (needed as usize).div_ceil(8)];
            if GetTokenInformation(
                token,
                TokenIntegrityLevel,
                buffer.as_mut_ptr().cast(),
                needed,
                &mut needed,
            ) == 0
            {
                return None;
            }
            let label = &*(buffer.as_ptr() as *const TOKEN_MANDATORY_LABEL);
            let count = *GetSidSubAuthorityCount(label.Label.Sid);
            if count == 0 {
                return None;
            }
            Some(*GetSidSubAuthority(label.Label.Sid, (count - 1) as u32))
        }
    }

    fn current_integrity_rid() -> Option<u32> {
        unsafe {
            let mut token: HANDLE = ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return None;
            }
            let rid = token_integrity_rid(token);
            CloseHandle(token);
            rid
        }
    }

    fn lower_current_token_to_medium() -> Result<(), String> {
        unsafe {
            let mut token: HANDLE = ptr::null_mut();
            if OpenProcessToken(
                GetCurrentProcess(),
                TOKEN_QUERY | TOKEN_ADJUST_DEFAULT,
                &mut token,
            ) == 0
            {
                return Err(format!(
                    "Could not open the process token (error {}).",
                    GetLastError()
                ));
            }
            let result = (|| {
                let mut sid = [0u8; SECURITY_MAX_SID_SIZE as usize];
                let mut sid_len = sid.len() as u32;
                if CreateWellKnownSid(
                    WinMediumLabelSid,
                    ptr::null_mut(),
                    sid.as_mut_ptr().cast(),
                    &mut sid_len,
                ) == 0
                {
                    return Err(format!(
                        "Could not create the medium integrity label (error {}).",
                        GetLastError()
                    ));
                }
                let sid_len = GetLengthSid(sid.as_mut_ptr().cast()) as usize;
                let total = size_of::<TOKEN_MANDATORY_LABEL>() + sid_len;
                let mut buffer = vec![0u64; total.div_ceil(8)];
                let label = buffer.as_mut_ptr() as *mut TOKEN_MANDATORY_LABEL;
                let sid_copy = (label as *mut u8).add(size_of::<TOKEN_MANDATORY_LABEL>());
                ptr::copy_nonoverlapping(sid.as_ptr(), sid_copy, sid_len);
                (*label).Label = SID_AND_ATTRIBUTES {
                    Sid: sid_copy.cast(),
                    Attributes: SE_GROUP_INTEGRITY,
                };
                if SetTokenInformation(token, TokenIntegrityLevel, label.cast(), total as u32) == 0
                {
                    return Err(format!(
                        "Could not lower the process to medium integrity (error {}).",
                        GetLastError()
                    ));
                }
                match token_integrity_rid(token) {
                    Some(rid) if rid <= SECURITY_MANDATORY_MEDIUM_RID => Ok(()),
                    Some(rid) => Err(format!(
                        "The process integrity level stayed too high (0x{rid:x})."
                    )),
                    None => Err("Could not verify the process integrity level.".to_string()),
                }
            })();
            CloseHandle(token);
            result
        }
    }

    /// Verify that administrator rights are gone and lower this process to Medium.
    pub fn ensure_standard_integrity() -> Result<(), String> {
        if is_elevated() {
            return Err("The new window still has administrator rights.".to_string());
        }
        lower_current_token_to_medium()
    }

    pub fn integrity_label() -> &'static str {
        super::integrity_label_for_rid(current_integrity_rid())
    }
}

fn integrity_label_for_rid(rid: Option<u32>) -> &'static str {
    match rid {
        Some(0x4000..) => "system",
        Some(0x3000..=0x3fff) => "high",
        Some(0x2000..=0x2fff) => "medium",
        Some(0x1000..=0x1fff) => "low",
        Some(_) => "untrusted",
        None => "unknown",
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

/// Verify that administrator rights are gone and lower this process to Medium.
pub fn ensure_standard_integrity() -> Result<(), String> {
    #[cfg(windows)]
    {
        win::ensure_standard_integrity()
    }
    #[cfg(not(windows))]
    {
        Err("No-admin windows are only available on Windows.".to_string())
    }
}

/// Friendly name of this process token's integrity level.
pub fn integrity_label() -> &'static str {
    #[cfg(windows)]
    {
        win::integrity_label()
    }
    #[cfg(not(windows))]
    {
        "unknown"
    }
}

#[cfg(windows)]
pub(crate) fn process_has_effective_admin(process: windows_sys::Win32::Foundation::HANDLE) -> bool {
    win::process_has_effective_admin(process)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_integrity_rids() {
        assert_eq!(integrity_label_for_rid(Some(0x2000)), "medium");
        assert_eq!(integrity_label_for_rid(Some(0x3000)), "high");
        assert_eq!(integrity_label_for_rid(Some(0x1000)), "low");
        assert_eq!(integrity_label_for_rid(Some(0x0)), "untrusted");
        assert_eq!(integrity_label_for_rid(Some(0x4000)), "system");
        assert_eq!(integrity_label_for_rid(None), "unknown");
    }
}
