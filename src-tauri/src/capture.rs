//! Offscreen window capture with `PrintWindow`.
//!
//! This module never calls `SetForegroundWindow`, `SendInput`, or moves the cursor.
//! Captures use `PW_RENDERFULLCONTENT` so WebView2/DirectComposition content is included
//! even when the window is covered or in the background.

#[cfg(windows)]
mod imp {
    use serde_json::{json, Value};
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::Storage::Xps::PrintWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClientRect, IsIconic, IsWindowVisible, IsZoomed,
    };

    // Render the full window content, including DirectComposition/WebView2 surfaces.
    const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;

    /// Current client-area metrics for the `/v1/state` payload.
    pub fn window_info(hwnd_raw: Option<isize>) -> Value {
        let Some(raw) = hwnd_raw else {
            return Value::Null;
        };
        let hwnd = raw as HWND;
        unsafe {
            let mut rect: RECT = std::mem::zeroed();
            if GetClientRect(hwnd, &mut rect) == 0 {
                return Value::Null;
            }
            json!({
                "width": rect.right - rect.left,
                "height": rect.bottom - rect.top,
                "visible": IsWindowVisible(hwnd) != 0,
                "minimized": IsIconic(hwnd) != 0,
                "maximized": IsZoomed(hwnd) != 0,
            })
        }
    }

    /// Capture the client area as PNG bytes. A minimized window is rejected because
    /// Windows reports a tiny placeholder rect for it instead of the restored size.
    pub fn capture_png(hwnd_raw: Option<isize>) -> Result<Vec<u8>, String> {
        let raw = hwnd_raw.ok_or_else(|| "The main window handle is not available.".to_string())?;
        let hwnd = raw as HWND;
        unsafe {
            if IsIconic(hwnd) != 0 {
                return Err(
                    "The window is minimized. Restore it before taking a screenshot.".to_string(),
                );
            }
            let mut rect: RECT = std::mem::zeroed();
            if GetClientRect(hwnd, &mut rect) == 0 {
                return Err("Could not measure the window.".to_string());
            }
            let width = rect.right - rect.left;
            let height = rect.bottom - rect.top;
            if width <= 0 || height <= 0 {
                return Err("The window has no drawable area.".to_string());
            }

            let screen_dc = GetDC(ptr::null_mut());
            if screen_dc.is_null() {
                return Err("Could not access the screen device context.".to_string());
            }
            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_null() {
                ReleaseDC(ptr::null_mut(), screen_dc);
                return Err("Could not create a capture device context.".to_string());
            }
            let bitmap = CreateCompatibleBitmap(screen_dc, width, height);
            if bitmap.is_null() {
                DeleteDC(mem_dc);
                ReleaseDC(ptr::null_mut(), screen_dc);
                return Err("Could not create a capture bitmap.".to_string());
            }

            let old = SelectObject(mem_dc, bitmap);
            let printed = PrintWindow(hwnd, mem_dc, PW_RENDERFULLCONTENT);

            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = width;
            // Negative height requests a top-down bitmap.
            info.bmiHeader.biHeight = -height;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            info.bmiHeader.biCompression = BI_RGB;

            let mut bgra = vec![0u8; (width as usize) * (height as usize) * 4];
            let lines = GetDIBits(
                mem_dc,
                bitmap,
                0,
                height as u32,
                bgra.as_mut_ptr().cast::<c_void>(),
                &mut info,
                DIB_RGB_COLORS,
            );

            SelectObject(mem_dc, old);
            DeleteObject(bitmap);
            DeleteDC(mem_dc);
            ReleaseDC(ptr::null_mut(), screen_dc);

            if printed == 0 {
                return Err("Windows could not capture the window content.".to_string());
            }
            if lines == 0 {
                return Err("Could not read the captured pixels.".to_string());
            }

            let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
            for pixel in bgra.chunks_exact(4) {
                rgb.push(pixel[2]);
                rgb.push(pixel[1]);
                rgb.push(pixel[0]);
            }
            encode_png(width as u32, height as u32, &rgb)
        }
    }

    fn encode_png(width: u32, height: u32, rgb: &[u8]) -> Result<Vec<u8>, String> {
        let mut output = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut output, width, height);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder
                .write_header()
                .map_err(|e| format!("Could not write the PNG header: {e}"))?;
            writer
                .write_image_data(rgb)
                .map_err(|e| format!("Could not encode the PNG: {e}"))?;
        }
        Ok(output)
    }
}

#[cfg(not(windows))]
mod imp {
    use serde_json::Value;

    pub fn window_info(_hwnd: Option<isize>) -> Value {
        Value::Null
    }

    pub fn capture_png(_hwnd: Option<isize>) -> Result<Vec<u8>, String> {
        Err("Screenshots are only available on Windows.".to_string())
    }
}

pub use imp::{capture_png, window_info};
