mod capture;
mod control;
mod elevation;
mod http;
mod launch;
mod links;
mod pty;
mod pty_batch;
#[cfg(windows)]
mod pty_job;
mod pty_session;
mod shell_paths;
mod shells;
mod token;
mod window;
mod wsl;

use pty::PtyManager;
use serde::Serialize;
use std::sync::Arc;
use tauri::{Manager, WindowEvent};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ShellLaunch {
    shell_id: String,
    wsl_distro: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BootstrapInfo {
    version: String,
    elevated: bool,
    integrity: String,
    launch_shell: Option<ShellLaunch>,
    shells: Vec<shells::ShellInfo>,
    control_enabled: bool,
}

/// Parse launch arguments for the initial shell. `--elevated` is only honored when
/// Windows reports that this process token is actually elevated. A non-admin
/// relaunch (`runas /trustlevel:0x20000`) passes `--shell=` and `--standard`
/// without `--elevated`.
fn parse_launch_request(args: &[String], actually_elevated: bool) -> Option<ShellLaunch> {
    let mut elevated_flag = false;
    let mut shell_id: Option<String> = None;
    let mut wsl_distro: Option<String> = None;

    for arg in args.iter().skip(1) {
        if arg == "--elevated" {
            elevated_flag = true;
        } else if let Some(value) = arg.strip_prefix("--shell=") {
            shell_id = Some(value.to_string());
        } else if let Some(value) = arg.strip_prefix("--wsl-distro=") {
            wsl_distro = Some(value.to_string());
        }
    }

    if elevated_flag && !actually_elevated {
        return None;
    }
    let raw_shell = shell_id?;
    let spec = shells::parse_shell_spec(&raw_shell, wsl_distro.as_deref()).ok()?;

    let normalized_id = match (&spec.kind, &spec.wsl_distro) {
        (shells::ShellKind::PowerShell, _) => "powershell".to_string(),
        (shells::ShellKind::Cmd, _) => "cmd".to_string(),
        (shells::ShellKind::Wsl, Some(distro)) => format!("wsl:{distro}"),
        (shells::ShellKind::Wsl, None) => "wsl".to_string(),
    };

    Some(ShellLaunch {
        shell_id: normalized_id,
        wsl_distro: spec.wsl_distro,
    })
}

#[tauri::command]
async fn bootstrap(
    state: tauri::State<'_, Arc<control::ControlState>>,
) -> Result<BootstrapInfo, String> {
    let elevated = elevation::is_elevated();
    let args: Vec<String> = std::env::args().collect();
    let launch_shell = parse_launch_request(&args, elevated);
    let catalog = tauri::async_runtime::spawn_blocking(shells::shell_catalog)
        .await
        .map_err(|e| format!("Could not list shells: {e}"))?;
    Ok(BootstrapInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        elevated,
        integrity: elevation::integrity_label().to_string(),
        launch_shell,
        shells: catalog,
        control_enabled: state.enabled(),
    })
}

#[tauri::command]
fn launch_ready() {
    elevation::signal_launch_ready();
}

#[tauri::command]
fn launch_failed() {
    elevation::signal_launch_failed();
}

#[tauri::command]
fn control_ready(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<control::ControlState>>,
) -> Result<bool, String> {
    control::start(state.inner(), app)
}

#[tauri::command]
fn control_respond(
    state: tauri::State<'_, Arc<control::ControlState>>,
    request_id: String,
    ok: bool,
    data: Option<serde_json::Value>,
    error: Option<String>,
) -> Result<(), String> {
    control::respond(state.inner(), &request_id, ok, data, error)
}

#[tauri::command]
async fn create_session(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<PtyManager>>,
    id: String,
    shell_id: String,
    wsl_distro: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let manager = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.create(&app, id, &shell_id, wsl_distro.as_deref(), cols, rows)
    })
    .await
    .map_err(|e| format!("Could not start the shell: {e}"))?
}

#[tauri::command]
fn write_session(
    state: tauri::State<'_, Arc<PtyManager>>,
    id: String,
    data: String,
) -> Result<(), String> {
    state.write(&id, &data)
}

#[tauri::command]
fn resize_session(
    state: tauri::State<'_, Arc<PtyManager>>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.resize(&id, cols, rows)
}

#[tauri::command]
async fn close_session(state: tauri::State<'_, Arc<PtyManager>>, id: String) -> Result<(), String> {
    let manager = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.close(&id))
        .await
        .map_err(|e| format!("Could not close the shell: {e}"))?
}

#[tauri::command]
async fn elevate_shell(shell_id: String, wsl_distro: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        elevation::elevate_to_admin(&shell_id, wsl_distro.as_deref())
    })
    .await
    .map_err(|e| format!("Could not start the elevated window: {e}"))?
}

#[tauri::command]
async fn deelevate_shell(
    app: tauri::AppHandle,
    shell_id: String,
    wsl_distro: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        elevation::deelevate_to_standard(&shell_id, wsl_distro.as_deref(), &app)
    })
    .await
    .map_err(|e| format!("Could not start the window without administrator rights: {e}"))?
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || links::open_external_url(&url))
        .await
        .map_err(|e| format!("Could not open the link: {e}"))?
}

#[tauri::command]
async fn clipboard_read_text() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut clipboard = arboard::Clipboard::new()
            .map_err(|e| format!("Could not access the clipboard: {e}"))?;
        match clipboard.get_text() {
            Ok(text) => Ok(text),
            Err(arboard::Error::ContentNotAvailable) => Ok(String::new()),
            Err(e) => Err(format!("Could not read the clipboard: {e}")),
        }
    })
    .await
    .map_err(|e| format!("Could not read the clipboard: {e}"))?
}

#[tauri::command]
async fn clipboard_write_text(text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut clipboard = arboard::Clipboard::new()
            .map_err(|e| format!("Could not access the clipboard: {e}"))?;
        clipboard
            .set_text(text)
            .map_err(|e| format!("Could not copy to the clipboard: {e}"))
    })
    .await
    .map_err(|e| format!("Could not copy to the clipboard: {e}"))?
}

pub fn run() {
    elevation::prepare_standard_process();
    let manager = Arc::new(PtyManager::default());
    let control_state = control::create_state(elevation::is_elevated(), env!("CARGO_PKG_VERSION"));
    #[cfg(windows)]
    let control_for_setup = control_state.clone();

    tauri::Builder::default()
        .manage(manager)
        .manage(control_state)
        .setup(move |app| {
            let base_dir = app.path().app_local_data_dir()?;
            let data_directory =
                if matches!(elevation::integrity_label(), "medium" | "low" | "untrusted") {
                    base_dir.join("webview2-medium")
                } else {
                    base_dir
                };
            let window = match window::create_main_window(app, data_directory) {
                Ok(window) => window,
                Err(error) => {
                    elevation::signal_launch_failed();
                    return Err(error.into());
                }
            };
            #[cfg(windows)]
            {
                use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                if let Ok(handle) = HasWindowHandle::window_handle(&window) {
                    if let RawWindowHandle::Win32(win32) = handle.as_raw() {
                        control_for_setup.set_hwnd(Some(win32.hwnd.get()));
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            launch_ready,
            launch_failed,
            control_ready,
            control_respond,
            create_session,
            write_session,
            resize_session,
            close_session,
            elevate_shell,
            deelevate_shell,
            open_external_url,
            clipboard_read_text,
            clipboard_write_text
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                if let Some(state) = window.try_state::<Arc<control::ControlState>>() {
                    control::stop(state.inner());
                }
                if let Some(state) = window.try_state::<Arc<PtyManager>>() {
                    state.close_all();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running rterminal");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn launch_request_ignores_flag_without_real_elevation() {
        let input = args(&["rterminal.exe", "--elevated", "--shell=cmd"]);
        assert_eq!(parse_launch_request(&input, false), None);
    }

    #[test]
    fn launch_request_accepts_standard_relaunch_shell_args() {
        let input = args(&["rterminal.exe", "--shell=cmd"]);
        assert_eq!(
            parse_launch_request(&input, false).unwrap(),
            ShellLaunch {
                shell_id: "cmd".to_string(),
                wsl_distro: None
            }
        );
        let input = args(&["rterminal.exe", "--shell=wsl", "--wsl-distro=Ubuntu 24.04"]);
        assert_eq!(
            parse_launch_request(&input, false).unwrap(),
            ShellLaunch {
                shell_id: "wsl:Ubuntu 24.04".to_string(),
                wsl_distro: Some("Ubuntu 24.04".to_string())
            }
        );
        let input = args(&["rterminal.exe"]);
        assert_eq!(parse_launch_request(&input, false), None);
        let input = args(&["rterminal.exe", "--shell=cmd", "--standard"]);
        assert_eq!(parse_launch_request(&input, false).unwrap().shell_id, "cmd");
    }

    #[test]
    fn launch_request_normalizes_selected_shells() {
        let input = args(&[
            "rterminal.exe",
            "--elevated",
            "--shell=wsl",
            "--wsl-distro=Ubuntu 24.04",
        ]);
        let launch = parse_launch_request(&input, true).unwrap();
        assert_eq!(launch.shell_id, "wsl:Ubuntu 24.04");
        assert_eq!(launch.wsl_distro.as_deref(), Some("Ubuntu 24.04"));

        let input = args(&["rterminal.exe", "--elevated", "--shell=powershell"]);
        assert_eq!(
            parse_launch_request(&input, true).unwrap(),
            ShellLaunch {
                shell_id: "powershell".to_string(),
                wsl_distro: None
            }
        );

        let input = args(&["rterminal.exe", "--elevated", "--shell=cmd"]);
        assert_eq!(
            parse_launch_request(&input, true).unwrap(),
            ShellLaunch {
                shell_id: "cmd".to_string(),
                wsl_distro: None
            }
        );
    }

    #[test]
    fn launch_request_rejects_unknown_or_malformed_shells() {
        let input = args(&["rterminal.exe", "--elevated", "--shell=bash"]);
        assert_eq!(parse_launch_request(&input, true), None);
        let input = args(&[
            "rterminal.exe",
            "--elevated",
            "--shell=wsl",
            "--wsl-distro=bad\nname",
        ]);
        assert_eq!(parse_launch_request(&input, true), None);
    }
}
