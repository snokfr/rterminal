# rterminal v0.1.0

Released: December 29, 2026

The first public release of rterminal, a fast Windows terminal emulator built with Tauri v2, Rust ConPTY, and xterm.js. Licensed under the [MIT License](../../LICENSE).

## Downloads

| File | Description |
| --- | --- |
| `rterminal.exe` | Standalone Windows x64 executable |
| `rterminal_0.1.0_x64-setup.exe` | NSIS installer (per-user, no administrator rights) |
| `rterminal_0.1.0_x64_en-US.msi` | MSI installer (per-machine, administrator rights required) |
| `SHA256SUMS.txt` | SHA-256 checksums |

Source code: <https://github.com/snokfr/rterminal/tree/v0.1.0>. GitHub also attaches source `.zip` and `.tar.gz` archives to the release page: <https://github.com/snokfr/rterminal/releases/tag/v0.1.0>.

## Highlights

- Custom dark title bar with tabs, shell picker, window controls, and JetBrains Mono.
- Shell discovery for PowerShell (`pwsh.exe` preferred, Windows PowerShell fallback), Command Prompt, and WSL distributions.
- `Admin` button and shell picker entries open a new elevated window through the Windows UAC prompt.
- Elevated windows have a `No admin` button and `Run without admin rights` entries. These open a new window through `runas.exe /trustlevel:0x20000`; the child checks that administrator rights are gone and lowers its token to Medium integrity.
- Separate WebView2 data folders for elevated and medium-integrity windows.
- Startup handshake: the child reports ready after a healthy init and shown window, or failed after a boot error. After a 30-second wait, a slow launch keeps watching for two minutes and reports a late result as a toast.
- Clickable HTTP(S) links, copy/paste shortcuts, find bar, and 10,000-line scrollback.
- Opt-in loopback control API (`--control` or `RTERMINAL_CONTROL=1`) with `tools/rtctl.py` and offscreen screenshots.

## Install

Run the NSIS setup, run the MSI package, or run `rterminal.exe` directly. Requirements: Windows 10 1809 or later (x64) and the WebView2 Runtime.

- `rterminal_0.1.0_x64-setup.exe` (NSIS) installs for the current user to `%LOCALAPPDATA%\rterminal` and does not need administrator rights. The wizard offers to create a desktop shortcut and to run the app at the end. A silent install adds a Start Menu shortcut.
- `rterminal_0.1.0_x64_en-US.msi` (MSI) installs for all users to `%ProgramFiles%\rterminal` and needs administrator rights. With UAC on, Windows shows the UAC prompt. With UAC off, start the MSI from an elevated prompt or with **Run as administrator**. Silent mode also needs an elevated prompt. The install adds a Start Menu shortcut, a Public Desktop shortcut, an `Uninstall rterminal` shortcut, an HKLM uninstall entry, and `HKLM\Software\rterminal\rterminal\InstallDir`.

Both uninstallers remove the program files, shortcuts, and uninstall entry, and keep `%LOCALAPPDATA%\rterminal\control` user data. The NSIS uninstaller leaves the `HKCU\Software\rterminal\rterminal` key (install path and language value) behind.

Silent install/uninstall:

```bash
# NSIS (no administrator rights)
rterminal_0.1.0_x64-setup.exe /S
"$LOCALAPPDATA\rterminal\uninstall.exe" /S

# MSI (elevated prompt required)
msiexec /i rterminal_0.1.0_x64_en-US.msi /qn /norestart
msiexec /x rterminal_0.1.0_x64_en-US.msi /qn /norestart
```

The files are unsigned, so SmartScreen may show a warning. Verify checksums before running:

```bash
sha256sum -c SHA256SUMS.txt
```

On Windows without `sha256sum`, use `certutil -hashfile <file> SHA256` and compare with `SHA256SUMS.txt`.

## Verified behavior

- Final release no-admin launch: parent High integrity `0x3000`, child Medium integrity `0x2000`, `elevated: false`, ready toast in 4.46 s; failed startup reported only failure in 1.98 s and exited 1.
- Clicking an HTTP(S) link in the Medium-integrity child opened the page in Chrome.
- A stub `wsl.exe` test verified WSL distro discovery, opening `WSL · TestDistro`, and sending input and receiving output in the tab.
- Installer checks passed 35/35: silent NSIS install/uninstall from a non-admin token; silent MSI install/uninstall from an elevated administrator token; installed files, shortcuts, uninstall entries, and checksums; launch of both installed `rterminal.exe` builds through the control API (`elevated: false`, one running `cmd` tab, clean close). The MSI-installed `rterminal.exe` hash matches the payload extracted from the MSI. Interactive wizard install and uninstall passed for both packages; each wizard shows the MIT License, and uninstall kept `control` user data.

## Notes and known limits

- Real UAC approve/cancel prompts were not exercised on the build machine because UAC is disabled there (`EnableLUA=0`). The cancel-error mapping is unit tested.
- WSL is not installed on the build machine, so a live WSL distribution launch was not exercised. WSL parsing and resolution are unit tested, and a stub `wsl.exe` live test verified the tab path.
- The MSI is per-machine and needs administrator rights. It was verified with an elevated administrator token; launching it without administrator rights fails with Windows Installer error 2503 on the build machine. Use the NSIS setup or an elevated prompt (`Run as administrator`) for the MSI.
- The NSIS uninstaller leaves the `HKCU\Software\rterminal\rterminal` key behind; it removes the program, shortcuts, and uninstall entry.
- Builds are unsigned.
- The control API is off by default. When enabled, it is equivalent to local shell access; keep it off unless needed.
- No settings screen, saved preferences, or auto-update.
