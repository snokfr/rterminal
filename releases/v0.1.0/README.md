# rterminal v0.1.0

Released: December 28, 2026

The first public release of rterminal, a fast Windows terminal emulator built with Tauri v2, Rust ConPTY, and xterm.js.

## Downloads

| File | Description |
| --- | --- |
| `rterminal.exe` | Standalone Windows x64 executable |
| `rterminal_0.1.0_x64-setup.exe` | NSIS installer |
| `rterminal_0.1.0_x64_en-US.msi` | MSI installer |
| `SHA256SUMS.txt` | SHA-256 checksums |

Source code: <https://github.com/snokfr/rterminal/tree/v0.1.0>. GitHub also attaches source `.zip` and `.tar.gz` archives to the release page: <https://github.com/snokfr/rterminal/releases/tag/v0.1.0>.

## Highlights

- Custom dark title bar with tabs, shell picker, and window controls.
- Shell discovery for PowerShell (`pwsh.exe` preferred, Windows PowerShell fallback), Command Prompt, and WSL distributions.
- `Admin` button and shell picker entries open a new elevated window through the Windows UAC prompt.
- Elevated windows have a `No admin` button and `Run without admin rights` entries that open a new window with the selected shell through `runas.exe /trustlevel:0x20000`.
- Launch-ready handshake: the parent window waits for the child window to report ready after a healthy startup, or failed after a boot error, instead of assuming success.
- Clickable HTTP(S) links, copy/paste shortcuts, find bar, and 10,000-line scrollback.
- Bundled JetBrains Mono font with fallbacks.
- Opt-in loopback control API (`--control` or `RTERMINAL_CONTROL=1`) with `tools/rtctl.py` client and offscreen screenshots.

## Install

Run `rterminal_0.1.0_x64-setup.exe` (NSIS) or `rterminal_0.1.0_x64_en-US.msi` (MSI), or run `rterminal.exe` directly. Requirements: Windows 10 1809 or later (x64) and the WebView2 Runtime.

The files are not code-signed, so SmartScreen may show a warning.

## Verify checksums

```bash
sha256sum -c SHA256SUMS.txt
```

On Windows without `sha256sum`, use `certutil -hashfile <file> SHA256` and compare with `SHA256SUMS.txt`.

## Notes and known limits

- `runas.exe /trustlevel:0x20000` removes administrator rights without a password prompt, but on some systems (including with UAC disabled) the token can stay high integrity. The UI labels therefore say "without administrator rights", not "standard user".
- Builds are unsigned.
- A real UAC approve/cancel prompt and a true split-token medium-integrity standard-user process were not exercised on the build machine because UAC is disabled there (`EnableLUA=0`).
- Full NSIS/MSI installation and launch of a live WSL distribution were not exercised on the build machine.
- The control API is off by default. When enabled, it is equivalent to local shell access; keep it off unless needed.
- No settings screen, saved preferences, or auto-update.
