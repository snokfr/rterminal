use serde::{Deserialize, Serialize};
use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// CREATE_NO_WINDOW keeps helper processes (WSL discovery) from flashing a console.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Do not let a stuck WSL service delay app startup forever.
const WSL_LIST_TIMEOUT: Duration = Duration::from_millis(1500);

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

/// Quote one argument with the Microsoft C runtime command-line rules.
pub fn quote_windows_argument(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".to_string();
    }
    let needs_quotes = arg.chars().any(|c| c.is_whitespace() || c == '"');
    if !needs_quotes {
        return arg.to_string();
    }

    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat('\\').take(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat('\\').take(backslashes));
                backslashes = 0;
                out.push(c);
            }
        }
    }
    out.extend(std::iter::repeat('\\').take(backslashes * 2));
    out.push('"');
    out
}

/// Arguments passed to the newly elevated rterminal.exe instance.
pub fn build_elevation_args(
    shell_id: &str,
    wsl_distro: Option<&str>,
) -> Result<Vec<String>, String> {
    let spec = parse_shell_spec(shell_id, wsl_distro)?;
    let mut args = vec![
        "--elevated".to_string(),
        format!("--shell={}", spec.kind.id()),
    ];
    if let Some(distro) = spec.wsl_distro {
        args.push(format!("--wsl-distro={distro}"));
    }
    Ok(args)
}

/// A single `lpParameters` string for ShellExecuteExW.
pub fn build_elevation_param_string(
    shell_id: &str,
    wsl_distro: Option<&str>,
) -> Result<String, String> {
    let args = build_elevation_args(shell_id, wsl_distro)?;
    Ok(args
        .iter()
        .map(|a| quote_windows_argument(a))
        .collect::<Vec<_>>()
        .join(" "))
}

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

fn local_exe(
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

fn path_dirs() -> Vec<PathBuf> {
    env::var_os("PATH")
        .map(|value| {
            env::split_paths(&value)
                .filter(|p| !p.as_os_str().is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn system_root_dir() -> Option<PathBuf> {
    env::var_os("SystemRoot")
        .or_else(|| env::var_os("WINDIR"))
        .map(PathBuf::from)
}

fn home_dir() -> Option<PathBuf> {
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

/// Decode `wsl.exe -l -q` output. WSL normally writes UTF-16LE with NUL bytes.
pub fn decode_wsl_bytes(bytes: &[u8]) -> String {
    let text = if bytes.contains(&0) {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    text.trim_start_matches('\u{feff}').replace('\0', "")
}

pub fn parse_wsl_distros(text: &str) -> Vec<String> {
    let mut distros: Vec<String> = Vec::new();
    for raw_line in text.lines() {
        let name = raw_line
            .trim()
            .trim_start_matches('\u{feff}')
            .trim_start_matches('*')
            .trim();
        if name.is_empty() || name.len() > 128 {
            continue;
        }
        if name.chars().any(|c| c.is_control()) {
            continue;
        }
        if name.contains("Windows Subsystem for Linux") {
            continue;
        }
        if distros
            .iter()
            .any(|existing| existing.to_lowercase() == name.to_lowercase())
        {
            continue;
        }
        distros.push(name.to_string());
    }
    distros
}

/// Ask `wsl.exe -l -q` for distributions. Returns empty on any failure or timeout.
pub fn list_wsl_distros(program: &Path) -> Vec<String> {
    let program = program.to_path_buf();
    let (tx, rx) = mpsc::channel();
    let spawned = thread::Builder::new()
        .name("rt-wsl-list".to_string())
        .spawn(move || {
            let mut command = Command::new(&program);
            command
                .args(["-l", "-q"])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            #[cfg(windows)]
            command.creation_flags(CREATE_NO_WINDOW);
            let distros = match command.output() {
                Ok(output) if output.status.success() => {
                    parse_wsl_distros(&decode_wsl_bytes(&output.stdout))
                }
                _ => Vec::new(),
            };
            let _ = tx.send(distros);
        });
    if spawned.is_err() {
        return Vec::new();
    }
    rx.recv_timeout(WSL_LIST_TIMEOUT).unwrap_or_default()
}

/// Build the shell catalog from explicit search locations. Kept pure for tests.
pub fn build_catalog(
    path_dirs: &[PathBuf],
    system_root: Option<&Path>,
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
    use std::fs;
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
    fn quotes_windows_arguments_for_runas() {
        assert_eq!(quote_windows_argument("--elevated"), "--elevated");
        assert_eq!(quote_windows_argument("--shell=wsl"), "--shell=wsl");
        assert_eq!(
            quote_windows_argument("--wsl-distro=Ubuntu 24.04"),
            "\"--wsl-distro=Ubuntu 24.04\""
        );
        assert_eq!(quote_windows_argument(""), "\"\"");
        assert_eq!(quote_windows_argument("a\"b"), "\"a\\\"b\"");
        assert_eq!(quote_windows_argument("C:\\My Dir\\"), "\"C:\\My Dir\\\\\"");
    }

    #[test]
    fn elevation_args_are_normalized() {
        assert_eq!(
            build_elevation_args("powershell", None).unwrap(),
            vec!["--elevated".to_string(), "--shell=powershell".to_string()]
        );
        assert_eq!(
            build_elevation_args("wsl:Ubuntu", None).unwrap(),
            vec![
                "--elevated".to_string(),
                "--shell=wsl".to_string(),
                "--wsl-distro=Ubuntu".to_string()
            ]
        );
        assert_eq!(
            build_elevation_param_string("wsl", Some("My Distro")).unwrap(),
            "--elevated --shell=wsl \"--wsl-distro=My Distro\""
        );
        assert!(build_elevation_args("nope", None).is_err());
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
        let temp = TempDir::new("nops");
        assert!(resolve_powershell_with(&[], None, &[]).is_none());
        let _ = temp;
    }

    #[test]
    fn decodes_utf16le_wsl_output() {
        let mut bytes = Vec::new();
        for unit in "Ubuntu-24.04\r\nDebian\r\n".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let decoded = decode_wsl_bytes(&bytes);
        assert_eq!(
            parse_wsl_distros(&decoded),
            vec!["Ubuntu-24.04".to_string(), "Debian".to_string()]
        );
    }

    #[test]
    fn parses_plain_and_deduplicates_distros() {
        let text = "\u{feff}Ubuntu\r\n* docker-desktop \r\nubuntu\r\n\r\nDebian\r\n";
        assert_eq!(
            parse_wsl_distros(text),
            vec![
                "Ubuntu".to_string(),
                "docker-desktop".to_string(),
                "Debian".to_string()
            ]
        );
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
