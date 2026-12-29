//! Launch arguments and command lines for new rterminal windows.

use crate::shells::parse_shell_spec;
use std::path::Path;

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

fn quote_join(args: &[String]) -> String {
    args.iter()
        .map(|a| quote_windows_argument(a))
        .collect::<Vec<_>>()
        .join(" ")
}

fn build_shell_args(shell_id: &str, wsl_distro: Option<&str>) -> Result<Vec<String>, String> {
    let spec = parse_shell_spec(shell_id, wsl_distro)?;
    let mut args = vec![format!("--shell={}", spec.kind.id())];
    if let Some(distro) = spec.wsl_distro {
        args.push(format!("--wsl-distro={distro}"));
    }
    Ok(args)
}

/// Arguments passed to a non-admin rterminal.exe instance.
///
/// `--standard` tells the child to verify it has no administrator rights and
/// lower its token integrity to Medium.
pub fn build_standard_args(
    shell_id: &str,
    wsl_distro: Option<&str>,
) -> Result<Vec<String>, String> {
    let mut args = build_shell_args(shell_id, wsl_distro)?;
    args.push("--standard".to_string());
    Ok(args)
}

/// Arguments passed to the newly elevated rterminal.exe instance.
pub fn build_elevation_args(
    shell_id: &str,
    wsl_distro: Option<&str>,
) -> Result<Vec<String>, String> {
    let mut args = vec!["--elevated".to_string()];
    args.extend(build_shell_args(shell_id, wsl_distro)?);
    Ok(args)
}

/// True when a window was started by the no-admin launch flow.
pub fn has_standard_flag(args: &[String]) -> bool {
    args.iter().skip(1).any(|arg| arg == "--standard")
}

/// A single `lpParameters` string for ShellExecuteExW.
pub fn build_elevation_param_string(
    shell_id: &str,
    wsl_distro: Option<&str>,
) -> Result<String, String> {
    Ok(quote_join(&build_elevation_args(shell_id, wsl_distro)?))
}

/// A single argument string for `runas.exe /trustlevel:0x20000`.
pub fn build_standard_param_string(
    shell_id: &str,
    wsl_distro: Option<&str>,
) -> Result<String, String> {
    Ok(quote_join(&build_standard_args(shell_id, wsl_distro)?))
}

/// Argument that tells a new window to signal its ready event after startup.
pub fn build_launch_event_arg(id: &str) -> String {
    format!("--launch-event={id}")
}

/// Extract a valid 32-hex launch marker from process arguments. Invalid values are ignored.
pub fn parse_launch_event(args: &[String]) -> Option<String> {
    args.iter().skip(1).find_map(|arg| {
        arg.strip_prefix("--launch-event=").and_then(|value| {
            (value.len() == 32 && value.chars().all(|c| c.is_ascii_hexdigit()))
                .then(|| value.to_ascii_lowercase())
        })
    })
}

/// Frontend event sent when a slow launch reports ready or failed after the wait timeout.
pub const EVENT_LAUNCH_LATE: &str = "launch://late";

/// Outcome events shared by a parent window and the new window it launched.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaunchOutcome {
    Ready,
    Failed,
}

impl LaunchOutcome {
    fn suffix(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Failed => "failed",
        }
    }
}

/// Per-session named event for one launch outcome.
pub fn launch_event_name(id: &str, outcome: LaunchOutcome) -> String {
    format!("Local\\rterminal-launch-{id}-{}", outcome.suffix())
}

/// Build the single command-line argument that `runas.exe` receives.
pub fn build_runas_command_line(executable: &Path, parameters: &str) -> String {
    let exe = executable.to_string_lossy();
    let quoted = quote_windows_argument(&exe);
    if parameters.is_empty() {
        quoted
    } else {
        format!("{quoted} {parameters}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn standard_args_mark_standard_mode_and_quote_distros() {
        assert_eq!(
            build_standard_args("cmd", None).unwrap(),
            vec!["--shell=cmd".to_string(), "--standard".to_string()]
        );
        assert_eq!(
            build_standard_param_string("wsl", Some("My Distro")).unwrap(),
            "--shell=wsl \"--wsl-distro=My Distro\" --standard"
        );
        assert_eq!(
            build_standard_param_string("wsl:Ubuntu 24.04", None).unwrap(),
            "--shell=wsl \"--wsl-distro=Ubuntu 24.04\" --standard"
        );
        assert!(build_standard_args("nope", None).is_err());
        assert!(has_standard_flag(&[
            "rterminal.exe".to_string(),
            "--standard".to_string()
        ]));
        assert!(!has_standard_flag(&["rterminal.exe".to_string()]));
    }

    #[test]
    fn parses_and_names_launch_ready_events() {
        let id = "0123456789abcdef0123456789abcdef";
        let args = vec![
            "rterminal.exe".to_string(),
            "--shell=cmd".to_string(),
            build_launch_event_arg(id),
        ];
        assert_eq!(parse_launch_event(&args).as_deref(), Some(id));
        assert_eq!(
            launch_event_name(id, LaunchOutcome::Ready),
            "Local\\rterminal-launch-0123456789abcdef0123456789abcdef-ready"
        );
        assert_eq!(
            launch_event_name(id, LaunchOutcome::Failed),
            "Local\\rterminal-launch-0123456789abcdef0123456789abcdef-failed"
        );

        let upper = vec![
            "rterminal.exe".to_string(),
            format!("--launch-event={}", id.to_uppercase()),
        ];
        assert_eq!(parse_launch_event(&upper).as_deref(), Some(id));
        assert_eq!(parse_launch_event(&["rterminal.exe".to_string()]), None);
        for bad in ["../../bad", "abcd", "xyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxy"] {
            let args = vec!["rterminal.exe".to_string(), format!("--launch-event={bad}")];
            assert_eq!(parse_launch_event(&args), None);
        }
    }

    #[test]
    fn builds_runas_command_line_with_quoted_path_and_args() {
        assert_eq!(
            build_runas_command_line(
                Path::new("C:\\Program Files\\rterminal\\rterminal.exe"),
                "--shell=wsl \"--wsl-distro=My Distro\""
            ),
            "\"C:\\Program Files\\rterminal\\rterminal.exe\" --shell=wsl \"--wsl-distro=My Distro\""
        );
        assert_eq!(
            build_runas_command_line(Path::new("C:\\rterminal.exe"), ""),
            "C:\\rterminal.exe"
        );
    }
}
