//! Main window creation with a WebView2 data directory chosen per integrity level.

use std::path::PathBuf;
use tauri::utils::config::Color;
use tauri::{App, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling";

/// Create the main rterminal window. The caller passes the WebView2 data directory
/// so elevated and medium-integrity windows never share one WebView2 browser process.
pub fn create_main_window(app: &App, data_directory: PathBuf) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("rterminal")
        .inner_size(1180.0, 760.0)
        .min_inner_size(720.0, 440.0)
        .center()
        .resizable(true)
        .decorations(false)
        .shadow(true)
        .visible(true)
        .background_color(Color(10, 14, 20, 255))
        .additional_browser_args(BROWSER_ARGS)
        .data_directory(data_directory)
        .build()
}
