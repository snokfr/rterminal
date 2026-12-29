//! Shell catalog, shell id parsing, and launch command resolution.

use crate::shell_paths::{
    find_wsl_with, home_dir, local_exe, path_dirs, resolve_powershell_with, system_root_dir,
};
use crate::wsl::{list_wsl_distros, parse_wsl_distros};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ShellInfo {
    /// Stable catalog id: `powershell`, `cmd`, `wsl`, or `wsl:<distro>`.
    pub id: String,
    /// One of `powershell`, `cmd`, or `wsl`.
    pub kind: String,
    /// Primary label shown in the shell picker.
    pub label: String,
    /// Short secondary line, for example the resolved executable.
    pub detail: String,
    /// Distribution name for a `wsl:<distro>` entry.
    pub wsl_distro: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShellKind {
    PowerShell,
    Cmd,
    Wsl,
}

impl ShellKind {
    pub fn id(&self) -> &'static str {
        match self {
            ShellKind::PowerShell => "powershell",
            ShellKind::Cmd => "cmd",
            ShellKind::Wsl => "wsl",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellSpec {
    pub kind: ShellKind,
    pub wsl_distro: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchCommand {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
}

fn validate_distro_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 128 {
        return Err("The WSL distribution name must be 1 to 128 characters.".to_string());
    }
    if name.chars().any(|c| c.is_control()) {
        return Err("The WSL distribution name has invalid characters.".to_string());
    }
    Ok(())
}

/// Validate and normalize a shell id plus optional WSL distribution.
///
/// Accepted inputs:
/// - `powershell`
/// - `cmd`
/// - `wsl` (default distribution), optionally with a separate `wsl_distro`
/// - `wsl:<distro>`, optionally with the same `wsl_distro`
pub fn parse_shell_spec(shell_id: &str, wsl_distro: Option<&str>) -> Result<ShellSpec, String> {
    match shell_id {
        "powershell" => {
            if wsl_distro.is_some() {
                return Err("A WSL distribution cannot be used with PowerShell.".to_string());
            }
            Ok(ShellSpec {
                kind: ShellKind::PowerShell,
                wsl_distro: None,
            })
        }
        "cmd" => {
            if wsl_distro.is_some() {
                return Err("A WSL distribution cannot be used with Command Prompt.".to_string());
            }
            Ok(ShellSpec {
                kind: ShellKind::Cmd,
                wsl_distro: None,
            })
        }
        "wsl" => {
            if let Some(distro) = wsl_distro {
                validate_distro_name(distro)?;
                Ok(ShellSpec {
                    kind: ShellKind::Wsl,
                    wsl_distro: Some(distro.to_string()),
                })
            } else {
                Ok(ShellSpec {
                    kind: ShellKind::Wsl,
                    wsl_distro: None,
                })
            }
        }
        other if other.starts_with("wsl:") => {
            let embedded = &other[4..];
            validate_distro_name(embedded)?;
            if let Some(explicit) = wsl_distro {
                validate_distro_name(explicit)?;
                if explicit != embedded {
                    return Err("The WSL distribution does not match the shell id.".to_string());
                }
            }
            Ok(ShellSpec {
                kind: ShellKind::Wsl,
                wsl_distro: Some(embedded.to_string()),
            })
        }
        _ => Err("Unknown shell.".to_string()),
    }
}

/// Build the shell catalog from explicit search locations. Kept pure for tests.
pub fn build_catalog(
    path_dirs: &[PathBuf],
    system_root: Option<&std::path::Path>,
    wsl_distros: &[String],
) -> Vec<ShellInfo> {
    let mut shells = Vec::new();

    if let Some((_, detail)) = resolve_powershell_with(path_dirs, system_root, path_dirs) {
        shells.push(ShellInfo {
            id: "powershell".to_string(),
            kind: "powershell".to_string(),
            label: "PowerShell".to_string(),
            detail: detail.to_string(),
            wsl_distro: None,
        });
    }

    if local_exe("cmd.exe", &["System32"], system_root, path_dirs).is_some() {
        shells.push(ShellInfo {
            id: "cmd".to_string(),
            kind: "cmd".to_string(),
            label: "Command Prompt".to_string(),
            detail: "cmd.exe".to_string(),
            wsl_distro: None,
        });
    }

    if local_exe("wsl.exe", &["System32"], system_root, path_dirs).is_some() {
        shells.push(ShellInfo {
            id: "wsl".to_string(),
            kind: "wsl".to_string(),
            label: "WSL".to_string(),
            detail: "Default distribution".to_string(),
            wsl_distro: None,
        });
        for distro in parse_wsl_distros(&wsl_distros.join("\n")) {
            shells.push(ShellInfo {
                id: format!("wsl:{distro}"),
                kind: "wsl".to_string(),
                label: distro.clone(),
                detail: "WSL distribution".to_string(),
                wsl_distro: Some(distro),
            });
        }
    }

    shells
}

pub fn shell_catalog() -> Vec<ShellInfo> {
    let dirs = path_dirs();
    let root = system_root_dir();
    let distros = find_wsl_with(root.as_deref(), &dirs)
        .map(|wsl| list_wsl_distros(&wsl))
        .unwrap_or_default();
    build_catalog(&dirs, root.as_deref(), &distros)
}

/// Resolve a shell request to an executable, arguments, and starting directory.
pub fn resolve_launch(shell_id: &str, wsl_distro: Option<&str>) -> Result<LaunchCommand, String> {
    let spec = parse_shell_spec(shell_id, wsl_distro)?;
    let dirs = path_dirs();
    let root = system_root_dir();
    let cwd = home_dir();

    match spec.kind {
        ShellKind::PowerShell => {
            let (program, _) =
                resolve_powershell_with(&dirs, root.as_deref(), &dirs).ok_or_else(|| {
                    "PowerShell was not found. Install pwsh or enable Windows PowerShell."
                        .to_string()
                })?;
            Ok(LaunchCommand {
                program,
                args: vec!["-NoLogo".to_string()],
                cwd,
            })
        }
        ShellKind::Cmd => {
            let program = local_exe("cmd.exe", &["System32"], root.as_deref(), &dirs)
                .ok_or_else(|| "Command Prompt (cmd.exe) was not found.".to_string())?;
            Ok(LaunchCommand {
                program,
                args: Vec::new(),
                cwd,
            })
        }
        ShellKind::Wsl => {
            let program =
                local_exe("wsl.exe", &["System32"], root.as_deref(), &dirs).ok_or_else(|| {
                    "WSL (wsl.exe) was not found. Install Windows Subsystem for Linux first."
                        .to_string()
                })?;
            let mut args = Vec::new();
            if let Some(distro) = spec.wsl_distro {
                args.push("-d".to_string());
                args.push(distro);
            }
            Ok(LaunchCommand { program, args, cwd })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell_paths::resolve_powershell_with;
    use std::env;
    use std::fs;
    use std::path::Path;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT_ID: AtomicUsize = AtomicUsize::new(0);

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(name: &str) -> Self {
            let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
            let path =
                env::temp_dir().join(format!("rterminal-test-{name}-{}-{id}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).expect("create temp dir");
            TempDir(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn touch(path: &Path) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create parent");
        }
        fs::write(path, b"").expect("write fake exe");
    }

    #[test]
    fn shell_spec_parses_all_known_kinds() {
        assert_eq!(
            parse_shell_spec("powershell", None).unwrap().kind,
            ShellKind::PowerShell
        );
        assert_eq!(parse_shell_spec("cmd", None).unwrap().kind, ShellKind::Cmd);
        assert_eq!(parse_shell_spec("wsl", None).unwrap().wsl_distro, None);
        assert_eq!(
            parse_shell_spec("wsl:Ubuntu 24.04", None)
                .unwrap()
                .wsl_distro
                .as_deref(),
            Some("Ubuntu 24.04")
        );
        assert_eq!(
            parse_shell_spec("wsl", Some("Debian"))
                .unwrap()
                .wsl_distro
                .as_deref(),
            Some("Debian")
        );
        assert_eq!(
            parse_shell_spec("wsl:Ubuntu", Some("Ubuntu"))
                .unwrap()
                .wsl_distro
                .as_deref(),
            Some("Ubuntu")
        );
    }

    #[test]
    fn shell_spec_rejects_invalid_input() {
        assert!(parse_shell_spec("bash", None).is_err());
        assert!(parse_shell_spec("wsl:", None).is_err());
        assert!(parse_shell_spec("wsl:bad\nname", None).is_err());
        assert!(parse_shell_spec("wsl:Ubuntu", Some("Debian")).is_err());
        assert!(parse_shell_spec("cmd", Some("Ubuntu")).is_err());
        assert!(parse_shell_spec("powershell", Some("Ubuntu")).is_err());
        let long = "x".repeat(129);
        assert!(parse_shell_spec(&format!("wsl:{long}"), None).is_err());
    }

    #[test]
    fn prefers_pwsh_over_windows_powershell() {
        let temp = TempDir::new("pwsh");
        let path_dir = temp.0.join("path");
        let root = temp.0.join("windows");
        touch(&path_dir.join("pwsh.exe"));
        touch(&root.join("System32/WindowsPowerShell/v1.0/powershell.exe"));
        let (program, detail) = resolve_powershell_with(
            std::slice::from_ref(&path_dir),
            Some(&root),
            std::slice::from_ref(&path_dir),
        )
        .unwrap();
        assert_eq!(program, temp.0.join("path").join("pwsh.exe"));
        assert_eq!(detail, "pwsh.exe");
    }

    #[test]
    fn falls_back_to_windows_powershell() {
        let temp = TempDir::new("winps");
        let empty_path = temp.0.join("empty");
        fs::create_dir_all(&empty_path).unwrap();
        let root = temp.0.join("windows");
        touch(&root.join("System32/WindowsPowerShell/v1.0/powershell.exe"));
        let (program, detail) = resolve_powershell_with(
            std::slice::from_ref(&empty_path),
            Some(&root),
            std::slice::from_ref(&empty_path),
        )
        .unwrap();
        assert_eq!(
            program,
            root.join("System32/WindowsPowerShell/v1.0/powershell.exe")
        );
        assert_eq!(detail, "Windows PowerShell");
    }

    #[test]
    fn returns_none_when_no_powershell_exists() {
        assert!(resolve_powershell_with(&[], None, &[]).is_none());
    }

    #[test]
    fn catalog_follows_required_order() {
        let temp = TempDir::new("catalog");
        let path_dir = temp.0.join("path");
        let root = temp.0.join("windows");
        touch(&path_dir.join("pwsh.exe"));
        touch(&root.join("System32/cmd.exe"));
        touch(&root.join("System32/wsl.exe"));
        let shells = build_catalog(
            &[path_dir],
            Some(&root),
            &["Ubuntu".to_string(), "Debian".to_string()],
        );
        let ids: Vec<&str> = shells.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["powershell", "cmd", "wsl", "wsl:Ubuntu", "wsl:Debian"]
        );
        assert_eq!(shells[0].detail, "pwsh.exe");
        assert_eq!(shells[2].detail, "Default distribution");
        assert_eq!(shells[3].wsl_distro.as_deref(), Some("Ubuntu"));
    }

    #[test]
    fn catalog_omits_missing_tools() {
        let shells = build_catalog(&[], None, &["Ubuntu".to_string()]);
        assert!(shells.is_empty());
    }
}
