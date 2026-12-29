//! WSL distribution discovery: run `wsl.exe -l -q`, decode its UTF-16 output, parse names.

use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// CREATE_NO_WINDOW keeps the WSL discovery helper from flashing a console.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Do not let a stuck WSL service delay app startup forever.
const WSL_LIST_TIMEOUT: Duration = Duration::from_millis(1500);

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

#[cfg(test)]
mod tests {
    use super::*;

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
}
