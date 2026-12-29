# rterminal — Project Brief and Knowledge Base

## 1. Product and Scope

rterminal is a fast, modern Windows terminal emulator: Tauri v2 shell, Rust backend with ConPTY through `portable-pty`, and an xterm.js frontend with Fit and WebGL addons. Licensed under the MIT License (`LICENSE`).

- **Admin launch:** `Run as administrator` opens a **new elevated window** through UAC (`ShellExecuteExW` with the `runas` verb). The normal window stays open. The child opens only the selected shell.
- **No-admin launch:** an elevated window has a `No admin` title-bar button and `Run without admin rights` shell-picker entries. They open a **new window** with only the selected shell through `runas.exe /trustlevel:0x20000` without a password prompt. The child gets `--standard`, verifies that the Administrators group is disabled, and lowers its process token to **Medium integrity**. UI text says `No admin` / "without administrator rights".
- **Default shell:** PowerShell (`pwsh.exe` first, then Windows PowerShell), else the first catalog entry. New tabs use the last shell picked in that window. WSL shows the default distro plus each distro from `wsl.exe -l -q`.
- **Window and extras:** frameless dark window with custom title bar, tabs, admin badge, window controls, JetBrains Mono (Cascadia Mono and Consolas fallbacks), 10,000-line scrollback, find bar (`Ctrl+Shift+F`), clickable HTTP(S) links, copy/paste shortcuts, and an opt-in loopback control API. No settings screen, saved preferences, or auto-update.
- **Keys:** `Ctrl+Shift+T` new tab, `Ctrl+Shift+W` close tab, `Ctrl+Tab` / `Ctrl+Shift+Tab` cycle, `Ctrl+1..9` select, `Ctrl+Shift+C` copy, `Ctrl+Shift+V` paste, plain `Ctrl+C` copies only with a selection. `Enter` / `Shift+Enter` / `Esc` in the find bar.
- **Deliverables:** unsigned Windows x64 release exe, per-user NSIS setup (no administrator rights), per-machine MSI installer (administrator rights required), `releases/` folder, and public GitHub repository `snokfr/rterminal` with tag/release `v0.1.0`.

## 2. Architecture

### Rust backend (`src-tauri/src/`)

- `lib.rs`: Tauri setup, bootstrap, commands, window cleanup, control state, main window creation.
- `window.rs`: creates the main window with the passed WebView2 data directory and browser args.
- `pty.rs`: session registry, ConPTY spawn, event threads.
- `pty_session.rs`: one session's writer/master/killer/job handles, exit state, bounded input, close.
- `pty_batch.rs`: output batching (`BATCH_DELAY` 4 ms, `BATCH_MAX_BYTES` 48 KiB).
- `pty_job.rs`: Windows Job Object per shell (`KILL_ON_JOB_CLOSE`, terminate on close).
- `shells.rs`: shell catalog, spec parsing, launch command resolution.
- `shell_paths.rs`: PATH/system-directory lookup and PowerShell fallback.
- `wsl.rs`: `wsl.exe -l -q` runner, UTF-16LE decoding, distro name parsing/filtering.
- `launch.rs`: Windows quoting, elevation/no-admin argument builders, `--standard` flag, `--launch-event` marker, ready/failed event names, `launch://late` event name.
- `elevation.rs`: elevated and no-admin launch flows, ready/failed handshake, late-outcome watcher, startup preparation.
- `token.rs`: effective-admin check (enabled Administrators group), integrity query, token lowering to Medium, integrity labels.
- `links.rs`: HTTP(S) validation and `ShellExecuteW`.
- `control.rs`: control API state, opt-in flags, discovery file, accept loop, page bridge.
- `http.rs`: loopback HTTP parsing, auth/origin checks, routing, status codes.
- `capture.rs`: offscreen `PrintWindow` PNG capture and window metrics.

Output flow: reader thread → batcher → base64 `pty://output` `{ id, data }`. `pty://exit` `{ id, code }` is emitted after queued output flushes, then the session leaves the registry and its handles close.

### Frontend (`src/`)

- `main.ts`, `boot.ts`: font preload, fatal-error screen, startup order: `initApp`, `show`, `focus`, then `signalReady` or `signalFailed`.
- `app.ts` (~290 lines): bootstrap and wiring; shared `newTab`, `closeTab`, `copySelection`, `pasteClipboard` action callbacks passed to controllers.
- `shell-view.ts`, `toasts.ts`, `window-chrome.ts`, `window-launch.ts`, `global-shortcuts.ts`, `context-menu.ts`, `clipboard-actions.ts`: shell markup, toasts, window controls/title, single-flight launches, shortcut routing, right-click copy/paste, clipboard policy.
- `tabs.ts` (~314 lines): tab list, pane/view creation, active selection, tab strip, close lifecycle.
- `tab-session.ts` (~282 lines): PTY start, pending input, output/exit routing, resize debounce, fitting, benign close-error filtering.
- `tab-input.ts`, `tab-snapshots.ts`: bounded pending input buffer; terminal text and control tab snapshots.
- `tab-strip.ts`, `menu.ts`, `search.ts`: tab strip rendering/pointer input; shell picker; find bar.
- `control-host.ts`, `control-bridge.ts`, `control-args.ts`: control adapter from app controllers, request dispatch, argument validation.
- `shell-meta.ts`, `shortcuts.ts`, `admin-slot.ts`, `ui.ts`, `terminal.ts`, `api.ts`, `styles.css`: catalog helpers, shortcut table, admin/no-admin controls, icons/sanitizing, xterm.js wrapper, typed IPC/event wrappers, styles.
- Tests: `src/*.test.ts` (Vitest + jsdom/node), shared fixtures in `src/test-fixtures.ts` and `src/test-terminal.ts`.

### IPC and events

- `bootstrap() -> { version, elevated, integrity, launchShell, shells, controlEnabled }`
- `create_session`, `write_session`, `resize_session`, `close_session`
- `elevate_shell`, `deelevate_shell`, `open_external_url`, `clipboard_read_text`, `clipboard_write_text`
- `control_ready`, `control_respond`, `launch_ready`, `launch_failed`
- Events: `pty://output`, `pty://exit`, `control://request`, `launch://late` (slow-launch follow-up message).

## 3. Key Invariants and Edge Cases

- Effective admin is the enabled Administrators group (`CheckTokenMembership`; with a token handle it must be an impersonation token). Never trust `TokenElevation` or `--elevated` alone.
- `--elevated` is honored only when the process is actually elevated. A no-admin relaunch passes `--shell=`, optional `--wsl-distro=`, `--standard`, and `--launch-event=<32 hex>`.
- A `--standard` child verifies it has no administrator rights and lowers its token to Medium before Tauri starts. Failure signals the parent's failed event and exits 1. Medium-integrity windows use `<app local data>\webview2-medium`; high/system windows use the default app local data directory.
- Elevated launch checks the returned process token and terminates it if admin rights are missing (for example with UAC disabled).
- Parent creates `Local\rterminal-launch-<id>-ready` and `...-failed` events with RAII handles. It waits up to 30 s on both: failed → error, timeout → "may still open" error plus a 2-minute watcher thread; a late ready/failed emits `launch://late` and the frontend shows a toast. Unknown/malformed markers are ignored.
- Closing a starting tab still closes the late backend session when `create_session` resolves; tab IDs are generated before spawn and output routes by ID.
- Resizes are coalesced (24 ms), zero sizes are rejected, input is capped (4 MiB per write, 256 KiB pending), and exited sessions reject further input.
- Last tab closed closes the window; `WindowEvent::Destroyed` closes all PTY sessions. WSL listing failure or timeout (1.5 s) is non-fatal.
- Control API is off by default; `--control` or `RTERMINAL_CONTROL=1` enables it. `--elevated` relaunches ignore inherited env enablement unless `--control` is passed. Binds `127.0.0.1` random port with a per-run bearer token; rejects non-loopback Host and any Origin; body cap 256 KiB; no foreground/mouse actions.

## 4. Verification

- Frontend: `npm test` — **121 tests in 22 files**; `npm run build` (tsc + Vite) passes.
- Rust: `cargo test --lib` — **38 tests**; `cargo clippy --all-targets -- -D warnings` and `cargo fmt --check` pass.
- License: MIT in `LICENSE`, `Cargo.toml`, `package.json`, `tauri.conf.json` (`licenseFile` included in bundles), README, release notes.
- Installers (final release artifacts, 35/35 automated checks passed): NSIS silent install/uninstall from a non-admin token installs to `%LOCALAPPDATA%\rterminal` (`rterminal.exe`, `uninstall.exe`), HKCU uninstall entry, Start Menu shortcut; the installed exe launched through the control API (`elevated: false`, one running `cmd` tab, clean close). MSI silent install/uninstall from an elevated administrator token installs to `%ProgramFiles%\rterminal` (HKLM uninstall entry `{8F48B975-568F-4738-BB33-B1CC266D54E2}`, HKLM `Software\rterminal\rterminal\InstallDir`, ProgramData Start Menu shortcut, Public Desktop shortcut, no user-profile shortcuts); the installed exe hash `701a9bb7…` equals the MSI payload extracted with `msiexec /a`, and the exe launched through the control API (`elevated: false`, one running `cmd` tab, clean close). Uninstall removed program files, shortcuts, and uninstall entries and kept `%LOCALAPPDATA%\rterminal\control`. Interactive NSIS wizard passed (Welcome → MIT License → Install Location `%LOCALAPPDATA%\rterminal` → Completing with `Run rterminal` unchecked and `Create desktop shortcut` checked → Finish; installed files, Desktop and Start Menu shortcuts, HKCU entry verified; uninstall wizard with `Delete the application data` unchecked → Uninstallation Complete; files/shortcuts/entry removed, `control` kept). Interactive elevated MSI wizard passed (Welcome → MIT License accepted → Destination Folder `C:\Program Files\rterminal\` → Ready → Installing → Completed with `Launch rterminal` unchecked → Finish; files, Public Desktop/ProgramData Start Menu shortcuts, HKLM entry and `InstallDir` verified; uninstall via `msiexec /x` confirmation Yes → removed; all removed, `control` kept). The NSIS uninstaller leaves `HKCU\Software\rterminal\rterminal` (default install path and `Installer Language` value; no uninstall entry).
- No-admin medium token (final release, live): parent `elevated: true`, integrity `0x3000` (high); child launched from menu `deelevate` for Command Prompt reported `elevated: false`, integrity `0x2000` (medium), with one running `cmd` tab; ready toast in 4.46 s. Failed start (missing WSL distro): wait result 1 in 1.98 s, only failed signaled, child exit 1. Link click in the medium child opened Chrome on `https://www.iana.org/help/example-domains`.
- WSL stub live (final release): fake `%SystemRoot%` with stub `wsl.exe`; `--shell=wsl --wsl-distro=TestDistro` opened `WSL · TestDistro`, stub printed `WSL_STUB_READY args=["-d", "TestDistro"]`, typed `hello-from-wsl-live-test` produced `stub_out: hello-from-wsl-live-test`.
- Remaining manual checks: real UAC approve/cancel prompt (this PC has UAC disabled, `EnableLUA=0`; cancel mapping unit tested), and a real WSL distribution launch (WSL is not installed on this PC; parsing/resolution are unit tested and the stub live test covers the tab path). The per-machine MSI was verified with an elevated administrator token; launching it without administrator rights fails with Windows Installer error 2503 on this PC (UAC off, `C:\Windows\Installer` writable only by SYSTEM/Administrators). Installer pages were verified interactively for both packages.

## 5. Control API (opt-in)

- Enable: `rterminal.exe --control` or `RTERMINAL_CONTROL=1`.
- Discovery: `%LOCALAPPDATA%\rterminal\control\<pid>.json` (override dir with `RTERMINAL_CONTROL_DIR`); holds port, token, pid, elevated, version, start time. Removed on graceful close; stale files pruned.
- Auth: `Authorization: Bearer <token>`; Host must be loopback; any Origin is rejected; constant-time token compare; no CORS.
- Endpoints: `GET /v1/health`, `GET /v1/state`, `GET /v1/screenshot`, `POST /v1/action` with `{ "action": name, "args": { ... } }`.
- Actions: `state`, `terminal_text`, `new_tab`, `close_tab`, `select_tab`, `send_text`, `shortcut`, `search`, `menu`. See `tools/rtctl.py --help`.
- Status: 400 bad request, 401 auth, 403 Host/Origin, 404 path, 405 method, 409 minimized screenshot, 413 body too large, 503 page bridge unavailable; action errors are HTTP 200 with `{ ok: false, error }`.
- Client: `python tools/rtctl.py health|state|text|shot|action ...` (`--pid` when several instances run).

## 6. Windows Notes

- ConPTY sizes use cols/rows; pixel size is 0. Shells run in the user profile, never through a shell string; `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=rterminal`.
- `runas /trustlevel:0x20000` disables Administrators but can leave `TokenElevation` and High integrity set. After it starts, the child lowers its token to Medium with `SetTokenInformation(TokenIntegrityLevel)` using `WinMediumLabelSid`.
- WebView2 fails with `0x80010108` ("object invoked has disconnected from its clients") if an elevated and a medium-integrity window share the same WebView2 user data folder. Each integrity class uses its own folder (`webview2-medium` for medium/low/untrusted).
- `wsl.exe -l -q` writes UTF-16LE with NUL bytes; decode, strip BOM/whitespace and leading `*`, drop the WSL help text, dedupe case-insensitively.
- GUI helper processes (`wsl.exe -l -q`) use `CREATE_NO_WINDOW`. Shell descendants die with a per-tab Job Object (`KILL_ON_JOB_CLOSE`).
- `ShellExecuteExW` returns false with `ERROR_CANCELLED` (1223) when UAC is declined; map it to the cancel message. Close the returned process handle.

## 7. Conventions and Key Paths

- TypeScript strict, Rust 2021, no frontend framework; all frontend IPC via `api.ts`; errors are plain readable strings.
- No telemetry or runtime network calls except the opt-in loopback control API and user-clicked links.
- Key files: `AGENT.md`, `README.md`, `LICENSE`, `releases/` (`releases/README.md`, `releases/v0.1.0/`), `src-tauri/tauri.conf.json`, `src-tauri/wix/main.wxs` (custom per-machine MSI template), `src-tauri/Cargo.toml`, `package.json`, `src-tauri/src/*.rs`, `src/*.ts`, `src/*.test.ts`, `tools/rtctl.py`.
- Build: `npm install`, `npm run build`, `npx tauri build`; test: `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml --lib`.

## 8. Progress Log

- [x] Scope, scaffold, backend, frontend, control API, release bundles, live control API checks, and docs completed.
- [x] First through fifth audits at user request: gaps fixed over time (screenshots 409, 413 draining, diagnostics gating, exited-session pruning, Rust module splits, app/tab controller splits, handshake ready/failed events, wording). Fifth audit scores: SPEC 8, DESIGN 8, CORRECTNESS 8, QUALITY 8.
- [x] License pass: added MIT `LICENSE`; set license/copyright in `package.json`, `Cargo.toml`, `tauri.conf.json`; updated README, releases index, and release notes; added `integrity` to bootstrap info.
- [x] No-admin hardening: `--standard` child verification and token lowering to Medium; per-integrity WebView2 data folder; `launch://late` watcher and frontend toast. Debug live check passed (parent high, child medium, 4.86 s handshake).
- [x] Refactor pass: split `tabs.ts` into tab list + `tab-session.ts`; split `app.ts` action closures; simplified control-host types; split Rust `pty.rs` into `pty.rs`/`pty_session.rs`/`pty_batch.rs`/`pty_job.rs`, `shells.rs` into `shells.rs`/`shell_paths.rs`/`wsl.rs`, `elevation.rs` token logic into `token.rs`; added `window.rs`; shared frontend test fixtures.
- [x] Final release build (per-machine MSI): `npx tauri build` exit 0; `rterminal.exe` 9,953,792 bytes, NSIS 2.26 MiB, MSI 3.29 MiB; copied to `releases/v0.1.0/`; `sha256sum -c` passes (`rterminal.exe` `426497aa…f1b7b2e59`, NSIS `aa9c75f6…0dfde070`, MSI `2720fd49…35e78f44`).
- [x] Per-machine MSI template: custom `src-tauri/wix/main.wxs` (`InstallScope="perMachine"`, `INSTALLDIR` under `ProgramFiles64Folder`, `DesktopFolder`/`ProgramMenuFolder` resolving to Public Desktop/ProgramData at runtime, HKLM `InstallDir`/uninstall-shortcut registry entries, HKCU keypaths for shortcut components, MIT license RTF, WebView2 download bootstrapper retained); `tauri.conf.json` points `bundle.windows.wix.template` at it. ProductCode `{8F48B975-568F-4738-BB33-B1CC266D54E2}`.
- [x] Installer final checks (35/35): silent NSIS non-admin install/uninstall, silent elevated MSI install/uninstall, checksums, files/shortcuts/uninstall entries, installed-exe launch through the control API for both packages, MSI payload hash match; all program files/shortcuts/entries removed and `control` kept. Interactive NSIS install/uninstall passed with MIT license page, `Run rterminal`/`Create desktop shortcut` options, and `Delete the application data` unchecked. Interactive elevated MSI install/uninstall passed with MIT license page, `C:\Program Files\rterminal\` destination, `Launch rterminal` unchecked, and confirmation + `Preparing to remove` uninstall; all removed and `control` kept.
- [x] Final release live checks: no-admin parent High `0x3000`, child Medium `0x2000`, `elevated: false`, one running `cmd` tab, toast in 4.46 s; failed start failed-only in 1.98 s (exit 1); HTTP link click in medium child opened Chrome; WSL stub tab test passed.
- [x] GitHub publication: commit `3bdd22d` pushed to `main`; annotated tag `v0.1.0` moved to it and force-pushed; release assets uploaded (`--clobber`) and re-downloaded checksums match `SHA256SUMS.txt`; release notes updated; GitHub reports license `MIT`.
- [x] Rebuilt release publication: commit `8925c41` pushed to `main`; annotated tag `v0.1.0` moved to it and force-pushed (tag object `5024fa9`); rebuilt assets uploaded (`--clobber`) and re-downloaded checksums match `SHA256SUMS.txt` (exe `426497aa…`, NSIS `aa9c75f6…`, MSI `2720fd49…`); release notes replaced with `releases/v0.1.0/README.md`; GitHub reports license `MIT`.
- [ ] Remaining: final audit (record scores here).

## 9. Troubleshooting Lessons

- In `windows-sys` 0.61, `OpenProcessToken` is in `Win32::System::Threading`; token policies and `SetTokenInformation` are in `Win32::Security`. `SE_GROUP_INTEGRITY` is not exposed in the enabled features; use `0x20`.
- `SetTokenInformation(TokenIntegrityLevel)` on the process token can lower High to Medium without SeTcbPrivilege, but only before WebView2 starts; sharing a WebView2 user data folder across integrity levels breaks WebView2 (`0x80010108`).
- On this PC `C:\Windows\Installer` grants write access only to SYSTEM and Administrators (inheritance disabled, Everyone read-only), and UAC is off (`EnableLUA=0`). MSI installs fail with 2503/2502 from non-admin/filtered tokens, including per-user MSIs, so the MSI is per-machine and must run with an elevated administrator token; the NSIS setup stays per-user and works without admin. `computer_launch_app` runs targets with a filtered token, so the MSI wizard hangs at `Installing rterminal` with 2503; launch it from the elevated shell instead.
- WiX per-machine customization: keep shortcut component keypaths under HKCU (ICE38/43/57), use `DesktopFolder`/`ProgramMenuFolder` (not `CommonDesktopFolder`/`CommonProgramsFolder`), and double backslashes in registry keys before Handlebars (`Software\\{{manufacturer}}\\{{product_name}}`).
- Interactive MSI on this PC can take over a minute even when healthy: `SRSetRestorePoint` took about 35 s during install and the uninstall spent about 80 s in restore/cleanup; check the verbose MSI log (`Back from server. Return value: 0`) instead of assuming a hang.
- Tauri `Builder::setup` can create the main window with `WebviewWindowBuilder::data_directory`; `tauri.conf.json` keeps `app.windows` empty so the data directory can be chosen at runtime.
- Threads that move Win32 handles in a closure must capture an `unsafe impl Send` wrapper whole, not a raw `HANDLE` field (Rust 2021 disjoint capture).
- xterm.js 6 needs `@xterm/xterm/css/xterm.css`; `SearchAddon` needs `allowProposedApi: true` and padding on `.xterm` for exact fitted cols/rows.
- `PrintWindow` is in `windows_sys::Win32::Storage::Xps`; minimized windows return a tiny image, so return 409 first.
- Drain a rejected oversized HTTP body before replying 413 to avoid a TCP RST.
- Debug builds use the console subsystem (console window for runas children); release builds use the Windows subsystem. Debug exe needs the dev server at `127.0.0.1:1420`; use `python -m http.server 1420 --bind 127.0.0.1 --directory dist` for standalone debug runs.
- `cargo test ... | tail` hides the exit status; capture it before reading logs.
