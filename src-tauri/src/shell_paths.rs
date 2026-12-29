//! Shell executable discovery from PATH and the Windows system directory.

use std::env;
use std::path::{Path, PathBuf};

pub fn find_on_path(executable: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    let mut names = vec![executable.to_string()];
    if !executable.to_ascii_lowercase().ends_with(".exe") {
        names.push(format!("{executable}.exe"));
    }
    for dir in dirs {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for name in &names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn local_exe(
    file: &str,
    system_subdirs: &[&str],
    system_root: Option<&Path>,
    search_dirs: &[PathBuf],
) -> Option<PathBuf> {
    if let Some(root) = system_root {
        let mut candidate = root.to_path_buf();
        for part in system_subdirs {
            candidate.push(part);
        }
        candidate.push(file);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    find_on_path(file, search_dirs)
}

/// Resolve PowerShell. `pwsh.exe` wins over Windows PowerShell.
pub fn resolve_powershell_with(
    pwsh_dirs: &[PathBuf],
    system_root: Option<&Path>,
    fallback_dirs: &[PathBuf],
) -> Option<(PathBuf, &'static str)> {
    if let Some(pwsh) = find_on_path("pwsh.exe", pwsh_dirs) {
        return Some((pwsh, "pwsh.exe"));
    }
    if let Some(root) = system_root {
        let windows_powershell = root
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        if windows_powershell.is_file() {
            return Some((windows_powershell, "Windows PowerShell"));
        }
    }
    if let Some(powershell) = find_on_path("powershell.exe", fallback_dirs) {
        return Some((powershell, "Windows PowerShell"));
    }
    None
}

pub fn find_wsl_with(system_root: Option<&Path>, search_dirs: &[PathBuf]) -> Option<PathBuf> {
    local_exe("wsl.exe", &["System32"], system_root, search_dirs)
}

pub fn path_dirs() -> Vec<PathBuf> {
    env::var_os("PATH")
        .map(|value| {
            env::split_paths(&value)
                .filter(|p| !p.as_os_str().is_empty())
                .collect()
        })
        .unwrap_or_default()
}

pub fn system_root_dir() -> Option<PathBuf> {
    env::var_os("SystemRoot")
        .or_else(|| env::var_os("WINDIR"))
        .map(PathBuf::from)
}

pub fn home_dir() -> Option<PathBuf> {
    if let Some(profile) = env::var_os("USERPROFILE") {
        if !profile.is_empty() {
            return Some(PathBuf::from(profile));
        }
    }
    match (env::var_os("HOMEDRIVE"), env::var_os("HOMEPATH")) {
        (Some(drive), Some(path)) => {
            let mut home = PathBuf::from(drive);
            home.push(path);
            Some(home)
        }
        _ => None,
    }
}
