# rterminal

A fast, modern Windows terminal emulator built with Tauri v2, Rust (ConPTY through `portable-pty`), and xterm.js.

![rterminal](src-tauri/icons/128x128.png)

## Features

- Frameless dark window with a custom title bar, tabs, drag region, and window controls.
- Shell picker with PowerShell (`pwsh.exe` first, then Windows PowerShell), Command Prompt, and installed WSL distributions.
- Administrator launch (`Admin` button or shell picker) opens a new elevated window through the Windows UAC prompt.
- Non-administrator launch (`No admin` button or `Run without admin rights` in the shell picker) opens a new window with the selected shell through `runas.exe /trustlevel:0x20000`. The child checks that administrator rights are gone and lowers its token to Medium integrity.
- Clickable HTTP(S) links, copy/paste shortcuts, 10,000-line scrollback, and compact find bar.
- Bundled JetBrains Mono font with Cascadia Mono and Consolas fallbacks.
- Opt-in loopback control API for local automation. It is off by default.

## Download

- GitHub Releases: <https://github.com/snokfr/rterminal/releases>
- Local release files: [`releases/v0.1.0/`](releases/v0.1.0/README.md)

The v0.1.0 release includes:

| File | Description |
| --- | --- |
| `rterminal.exe` | Standalone Windows x64 executable |
| `rterminal_0.1.0_x64-setup.exe` | NSIS installer (per-user, no administrator rights) |
| `rterminal_0.1.0_x64_en-US.msi` | MSI installer (per-machine, administrator rights required) |
| `SHA256SUMS.txt` | SHA-256 checksums |

The project is released under the [MIT License](LICENSE).

Requirements: Windows 10 version 1809 or later (x64) and the Microsoft Edge WebView2 Runtime. Windows 11 and up-to-date Windows 10 include WebView2.

The builds are not code-signed. Windows SmartScreen may show a warning. Verify the checksums before you run a file:

```bash
cd releases/v0.1.0
sha256sum -c SHA256SUMS.txt
```

Choose one installer:

- `rterminal_0.1.0_x64-setup.exe` (NSIS) installs for the current user to `%LOCALAPPDATA%\rterminal` and does not need administrator rights. The wizard offers to create a desktop shortcut and to run the app at the end. A silent install adds a Start Menu shortcut.
- `rterminal_0.1.0_x64_en-US.msi` (MSI) installs for all users to `%ProgramFiles%\rterminal` and needs administrator rights. With UAC on, Windows shows the UAC prompt. With UAC off, start the MSI from an elevated prompt or with **Run as administrator**. Silent mode also needs an elevated prompt. The install adds a Start Menu shortcut, a Public Desktop shortcut, an `Uninstall rterminal` shortcut, an HKLM uninstall entry, and `HKLM\Software\rterminal\rterminal\InstallDir`.

Silent install and uninstall commands:

```bash
# NSIS (no administrator rights; installs to %LOCALAPPDATA%\rterminal)
rterminal_0.1.0_x64-setup.exe /S
"$LOCALAPPDATA\rterminal\uninstall.exe" /S

# MSI (elevated prompt required; installs to %ProgramFiles%\rterminal)
msiexec /i rterminal_0.1.0_x64_en-US.msi /qn /norestart
msiexec /x rterminal_0.1.0_x64_en-US.msi /qn /norestart
```

The final packages passed 35 automated checks on the build machine: silent NSIS install and uninstall from a non-admin token, silent MSI install and uninstall from an elevated administrator token, checksums, installed files, shortcuts and uninstall entries, and launch of each installed `rterminal.exe` through the control API (`elevated: false`, one running `cmd` tab, clean close). The MSI-installed `rterminal.exe` hash matches the payload extracted from the MSI. Uninstall removed the program files, shortcuts, and uninstall entries for both packages and kept `%LOCALAPPDATA%\rterminal\control`.

The interactive wizard install and uninstall also passed for both packages. Each wizard shows the MIT License. The NSIS wizard installs to `%LOCALAPPDATA%\rterminal`; its uninstaller keeps user data unless `Delete the application data` is selected. The MSI wizard installs to `C:\Program Files\rterminal\` when it runs with administrator rights.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Ctrl+Shift+T` | New tab |
| `Ctrl+Shift+W` | Close tab |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Ctrl+1` .. `Ctrl+9` | Select tab |
| `Ctrl+Shift+C` | Copy selection |
| `Ctrl+C` | Copy when text is selected; otherwise send to the shell |
| `Ctrl+Shift+V` | Paste |
| `Ctrl+Shift+F` | Open or close find bar |
| `Enter` / `Shift+Enter` | Next / previous match in find bar |
| `Esc` | Close find bar |

## Non-admin windows and limits

Windows cannot mix administrator and non-administrator tabs in one process. Both launch actions therefore open a new window with only the selected shell.

`runas.exe /trustlevel:0x20000` removes administrator rights without a password prompt. The child then verifies that the Administrators group is disabled and lowers its own token to Medium integrity (verified live: parent High `0x3000`, child Medium `0x2000`, `elevated: false`). The UI says ``No admin`` and "without administrator rights" because the token starts from the restricted `runas` token.

A healthy child signals ready only after its UI initializes and its window is shown. If startup fails, it signals failed. The parent waits up to 30 seconds. If startup takes longer, the parent says the window may still open and keeps watching for two more minutes; a late ready or failed result is shown as a follow-up toast. Medium-integrity windows use a separate WebView2 data folder (`webview2-medium`) so they never share a WebView2 browser process with an elevated window. Final release live check: parent High `0x3000`, child Medium `0x2000`, `elevated: false`, ready toast in 4.46 s; a failed start reported only failure in 1.98 s and exited with code 1. A link click in a Medium-integrity child opened Chrome on the target page.

## Build from source

Prerequisites: Node.js 20+, Rust 1.77+, the MSVC build tools, and WebView2.

```bash
npm install
npm run tauri dev        # run the desktop app in development
npm test                 # Vitest frontend tests
npm run build            # TypeScript check and Vite bundle
cargo test --manifest-path src-tauri/Cargo.toml --lib
npx tauri build          # release exe, NSIS installer, and MSI
```

Release outputs are written to:

- `src-tauri/target/release/rterminal.exe`
- `src-tauri/target/release/bundle/nsis/rterminal_0.1.0_x64-setup.exe`
- `src-tauri/target/release/bundle/msi/rterminal_0.1.0_x64_en-US.msi`

## Control API

Start with `rterminal.exe --control` or set `RTERMINAL_CONTROL=1` before launch. The API binds to `127.0.0.1` on a random port with a per-run bearer token and writes a discovery file under `%LOCALAPPDATA%\rterminal\control`. It can read tabs and terminal text, send input, run menu/search actions, and take offscreen screenshots while the window stays in the background.

```bash
python tools/rtctl.py health
python tools/rtctl.py state
python tools/rtctl.py shot --out shot.png
```

See [`AGENT.md`](AGENT.md) for endpoints, security details, and architecture.

## Project layout

- `src/` — TypeScript frontend and Vitest tests
- `src-tauri/` — Rust backend, Tauri configuration, icons, and bundle settings
- `tools/rtctl.py` — standard-library client for the control API
- `releases/` — versioned release files and notes
- `AGENT.md` — project brief, architecture, and verification notes

## Known limitations

- Builds are unsigned.
- A real UAC approve/cancel prompt was not exercised on the build machine because UAC is disabled there (`EnableLUA=0`). The cancel-error mapping is unit tested.
- WSL is not installed on the build machine, so a real WSL distribution launch was not exercised. WSL discovery and command resolution are unit tested, and a live stub `wsl.exe` test on the final release verified the `wsl:TestDistro` tab launch and PTY input/output.
- The MSI is per-machine and needs administrator rights. It was verified with an elevated administrator token. Launching it without administrator rights fails with Windows Installer error 2503 on the build machine because UAC is off (`EnableLUA=0`). Use the NSIS setup or an elevated prompt (`Run as administrator`) for the MSI.
- The NSIS uninstaller leaves the `HKCU\Software\rterminal\rterminal` key (install path and language value) behind. It removes the program, shortcuts, and uninstall entry.
- No settings screen, saved preferences, or auto-update.
