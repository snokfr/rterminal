# rterminal

A fast, modern Windows terminal emulator built with Tauri v2, Rust (ConPTY through `portable-pty`), and xterm.js.

![rterminal](src-tauri/icons/128x128.png)

## Features

- Frameless dark window with a custom title bar, tabs, drag region, and window controls.
- Shell picker with PowerShell (`pwsh.exe` first, then Windows PowerShell), Command Prompt, and installed WSL distributions.
- Administrator launch (`Admin` button or shell picker) opens a new elevated window through the Windows UAC prompt.
- Non-administrator launch (`No admin` button or `Run without admin rights` in the shell picker) opens a new window with the selected shell through `runas.exe /trustlevel:0x20000`.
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
| `rterminal_0.1.0_x64-setup.exe` | NSIS installer |
| `rterminal_0.1.0_x64_en-US.msi` | MSI installer |
| `SHA256SUMS.txt` | SHA-256 checksums |

Requirements: Windows 10 version 1809 or later (x64) and the Microsoft Edge WebView2 Runtime. Windows 11 and up-to-date Windows 10 include WebView2.

The builds are not code-signed. Windows SmartScreen may show a warning. Verify the checksums before you run a file:

```bash
cd releases/v0.1.0
sha256sum -c SHA256SUMS.txt
```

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

`runas.exe /trustlevel:0x20000` removes administrator rights without a password prompt, but on some systems (for example with UAC disabled) the new process can keep a high integrity level. The UI therefore says "without administrator rights" instead of "standard user". If a new window fails to start, the parent window reports an error. A healthy child signals ready only after its UI initializes and its window is shown.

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
- A real UAC approve/cancel prompt was not exercised on the build machine because UAC is disabled there (`EnableLUA=0`). A true split-token medium-integrity process was not tested.
- Full NSIS/MSI installation and launch of a live WSL distribution were not exercised on the build machine.
- No settings screen, saved preferences, or auto-update.
