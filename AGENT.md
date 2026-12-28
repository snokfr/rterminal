# rterminal — Project Brief and Knowledge Base

## 1. Product

rterminal is a fast, modern Windows terminal emulator. It uses a Tauri v2 desktop shell, a Rust backend with ConPTY through `portable-pty`, and an xterm.js frontend with Fit and WebGL addons.

Confirmed scope (from the product owner):

- **Admin launch:** `Run as administrator` starts a **new elevated rterminal window** through UAC (`runas`). The normal window stays open. The elevated window opens only the shell the user selected.
- **Default shell:** First tab uses `pwsh.exe` when found, else Windows PowerShell (`powershell.exe`). New tabs use the last shell picked in that window.
- **WSL:** Shell picker shows `WSL` (default distro) and each installed distro reported by `wsl.exe -l -q`.
- **Window:** Frameless dark window. Tabs, drag region, admin state, and window controls share one custom title bar.
- **Extras:** Copy/paste shortcuts, clickable HTTP(S) links, 10,000-line scrollback, compact in-terminal search (`Ctrl+Shift+F`). No settings screen and no saved preferences.
- **Keys (Windows Terminal style):** `Ctrl+Shift+T` new tab, `Ctrl+Shift+W` close tab, `Ctrl+Tab` / `Ctrl+Shift+Tab` cycle, `Ctrl+1..9` select tab, `Ctrl+Shift+C` / `Ctrl+Shift+V` copy/paste, `Ctrl+Shift+F` search. Plain `Ctrl+C` copies only when text is selected; otherwise it goes to the shell.
- **Font:** Bundle JetBrains Mono. Fall back to Cascadia Mono, then Consolas.
- **Look:** Electric cyan accent on near-black graphite surfaces. Amber marks administrator mode.
- **Deliverables:** Unsigned release NSIS installer, MSI installer, and standalone Windows x64 executable.
- **Automation API (added later at user request):** An opt-in loopback HTTP API (no MCP server) lets a local agent inspect state, read terminal text, create/select/close tabs, send input, send shortcuts, run search, use the menu, and take PNG screenshots without moving the mouse or changing the foreground window.

## 2. Implementation Plan

### Architecture

- **Rust backend (`src-tauri/`)**
  - `pty.rs`: session registry, ConPTY spawn, input/resize, output batching, UTF-8 safety, child/process-tree cleanup. One session has an ID chosen by the caller, a shell spec, a PTY master/writer, a child killer, and a Windows Job Object (kill on close).
  - `shells.rs`: Windows shell discovery (PowerShell smart fallback, `cmd.exe`, WSL and distros) and command resolution. Unit-tested parsers for UTF-16 WSL output.
  - `elevation.rs`: actual token elevation check and `ShellExecuteExW("runas")` relaunch with `--elevated --shell <id> --wsl-distro <name>`. Never labels a normal process as elevated.
  - `control.rs`: opt-in loopback HTTP control API, bearer-token auth, discovery file, request bridge to the page, and offscreen `PrintWindow` PNG screenshots.
  - `lib.rs`: Tauri setup, bootstrap info, commands, window cleanup hook, and control-API state.
  - Output flow: reader thread → bounded-burst batcher (4 ms or 48 KiB) → base64 `pty://output` event `{ id, data }`. Exit event `pty://exit` `{ id, code }` is emitted only after buffered output is flushed.
- **Frontend (`src/`)**
  - `main.ts`: font preload, bootstrap, app startup.
  - `app.ts`: tab model/lifecycle, global output/exit routing, title bar, shell menu, shortcuts, admin action, search bar, toasts.
  - `terminal.ts`: one xterm.js instance per tab, FitAddon + WebglAddon (DOM fallback), SearchAddon, WebLinksAddon, resize debouncing, selection/copy/paste handling.
  - `api.ts`: typed Tauri invoke wrappers, base64 decoding, event names, control bridge events.
  - `styles.css`: custom title bar, tabs, menu, search, dark theme, focus states.
  - `terminal.ts` imports `@xterm/xterm/css/xterm.css`; without it the canvases and helper elements are unpositioned.
  - `assets/fonts/`: bundled JetBrains Mono (OFL) with license.
- **IPC contract**
  - `bootstrap() -> { version, elevated, launchShell, shells, controlEnabled }`
  - `create_session(id, shellId, wslDistro, cols, rows)`
  - `write_session(id, data)`, `resize_session(id, cols, rows)`, `close_session(id)`
  - `open_external_url(url)`, `clipboard_read_text()`, `clipboard_write_text(text)`
  - `elevate_shell(shellId, wslDistro)`
  - `control_ready()`, `control_respond(requestId, ok, data, error)`
  - Events: `pty://output`, `pty://exit`, `control://request`

### Milestones (one scoped commit each)

1. Plan and living knowledge base (`AGENT.md`).
2. Baseline project: Vite + TypeScript frontend, Tauri v2 config, capabilities, app icon, bundled font.
3. Rust backend: shell discovery, PTY sessions, batched output, resize/input, cleanup, elevation, clipboard, URL opening. Unit tests.
4. Frontend shell: custom title bar, tab lifecycle, shell picker, admin action, shortcuts, xterm wiring, search, links.
4b. Control API: opt-in loopback HTTP server, token auth, page bridge actions, offscreen screenshots, and `tools/rtctl.py` client.
5. Fidelity and polish pass: process cleanup, event-listener cleanup, resize math, keyboard conflicts, admin clarity, CSS details, batching.
6. Automated tests and build checks: `cargo test`, `cargo clippy`, TypeScript/Vite build, Tauri debug/release builds, NSIS/MSI bundles. Manual Windows checklist.
7. Final review and report.

### Edge Cases

- UAC cancel (`ERROR_CANCELLED`) shows a clear message; no fake elevated tab appears.
- `--elevated` CLI flag is never trusted alone; the UI reads the real Windows token elevation state.
- Closing a tab while it is still starting must close the newly created backend session when the create call resolves.
- Output can beat the `create_session` response. Tab IDs are generated by the frontend and routed globally, and the terminal is open before spawn.
- Exit events must not overtake the last output burst.
- UTF-8 characters split across ConPTY reads must not be corrupted.
- Rapid resizes are coalesced; hidden terminals are never fitted; invalid/zero sizes are ignored.
- Last tab closed → window closes → backend kills all sessions. Window destroyed path also closes all sessions.
- `wsl.exe -l -q` output is UTF-16LE on Windows; failures and missing distros are non-fatal.
- WSL entry can start even when there is no usable distro; the tab stays open showing the process error instead of vanishing.
- WebGL context loss falls back to the DOM renderer, refreshes, and keeps the session.
- Control API is off unless `--control` or `RTERMINAL_CONTROL=1` is set. It never enables itself through `--elevated` UAC relaunch from an inherited environment variable.
- Control API screenshots and actions never call `SetForegroundWindow` or `SendInput`. Closing the last tab through the API delays window close briefly so the HTTP response can finish.
- Search bar shortcuts must not send characters to the shell.
- New-tab `+` uses the last picked shell in that window; shell switch is explicit through the menu.

### Verification

- Rust unit tests: shell ID validation, shell resolution with fake PATH, WSL UTF-16 parser, UTF-8 streaming decoder, elevation arg builder, resize clamping, URL validation, output batch splitting.
- Frontend checks: `tsc --noEmit`, `vite build`.
- Tauri checks: debug build, release build, NSIS + MSI artifacts present.
- Manual Windows checklist: launch normal window, run each shell, multiple tabs, resize, heavy output (`1..200000 | % { $_ }`), unicode, `Ctrl+Shift+W`, UAC admin launch (cancel and approve), admin window badge and selected shell, copy/paste, search, links, last-tab close cleanup in Task Manager.
- Control API checks: 401 without/bad token, 403 with an Origin header, state/terminal_text reflect shell output, offscreen screenshot updates while another window is foreground, every action works, `/v1/health` responds, discovery file is removed on close, API is absent without `--control`.

## 2b. Control API (opt-in, no MCP server)

- **Enable:** `rterminal.exe --control` or environment variable `RTERMINAL_CONTROL=1`. `--control` is explicit and is the only way to enable the API on an elevated instance. `--elevated` relaunches ignore an inherited `RTERMINAL_CONTROL` unless `--control` is also passed.
- **Discovery:** `%LOCALAPPDATA%\rterminal\control\<pid>.json` (override folder with `RTERMINAL_CONTROL_DIR`). It holds port, bearer token, pid, elevated, version, and start time. The file is removed on graceful close; stale files from dead processes are pruned at startup and ignored by the client.
- **Security:** binds `127.0.0.1` on an ephemeral port; every request needs `Authorization: Bearer <token>`; rejects non-loopback `Host` and any `Origin` header (no browser/CSRF access); no CORS; bodies capped at 256 KiB; constant-time token compare. The API is equivalent to shell access, so keep it off unless needed.
- **Endpoints:**
  - `GET /v1/health` → `{ ok, app, protocol, version, pid, elevated }`
  - `GET /v1/state` → `{ ok, data }` with frontend state plus `window` (`width`, `height`, `visible`, `minimized`, `maximized`) and `control` info.
  - `GET /v1/screenshot` → PNG bytes. Uses `PrintWindow(hwnd, dc, PW_RENDERFULLCONTENT)` and the client rect, so no focus change or mouse movement is needed. If the window is minimized, returns 409 JSON (`Restore it before taking a screenshot.`); check `window.minimized` in `/v1/state`.
  - `POST /v1/action` with `{ "action": name, "args": { ... } }` → `{ ok, data }` or `{ ok: false, error }`. Bad JSON or unknown actions return 400. A body over 256 KiB is drained up to a bound and rejected with 413 JSON.
- **HTTP status codes:** 400 bad request, 401 missing/wrong token, 403 bad Host or any Origin, 404 unknown path, 405 wrong method, 409 screenshot unavailable (minimized), 413 body too large, 503 page bridge unavailable. Processed page errors return HTTP 200 with `{ ok: false, error }`.
- **Actions:** `state`, `terminal_text { tabId?, maxLines? }`, `new_tab { shellId?, wslDistro? }`, `close_tab { tabId? }`, `select_tab { tabId? | index? }`, `send_text { tabId?, text, appendNewline? }`, `shortcut { keys: ["ctrl","shift","t"] }`, `search { operation: open|close|toggle|query|next|previous, query? }`, `menu { operation: open|close|toggle|pick, shellId?, wslDistro?, action? }`. Tab indexes are 0-based. The page executes actions through the `control://request` event and replies with `control_respond`.
- **Background rendering:** `tauri.conf.json` passes `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling` (the first three features are Tauri's defaults, repeated because custom args replace them). This keeps the WebGL terminal painting while the window is covered, so screenshots stay current without stealing focus.
- **Client:** `python tools/rtctl.py health`, `state`, `text [--tab ID] [--max-lines N]`, `shot [--out FILE]`, `action NAME --args '{...}'`. Add `--pid` when several instances run.

## 3. Windows ConPTY / UAC Notes

- ConPTY comes from `portable-pty`'s native PTY system. `PtySize.pixel_width` / `pixel_height` stay 0; cols/rows drive layout.
- Gate the app on Windows; ConPTY requires Windows 10 1809+ with a supported conhost.
- A child process inherits the token of rterminal.exe. Therefore a shell is elevated only when the whole rterminal process is elevated. UAC cannot elevate one process in place; we launch a new elevated instance with `ShellExecuteExW` and verb `runas`.
- `ShellExecuteExW` returns false with `ERROR_CANCELLED` (1223) when the user declines UAC. Close the returned process handle after success.
- Check `TokenElevation` with `GetTokenInformation`; do not infer elevation from arguments.
- `wsl.exe` prints distro names as UTF-16LE (NUL bytes between ASCII chars). Decode accordingly and strip whitespace/BOM.
- GUI-subsystem helper subprocesses (`wsl.exe -l -q`) use `CREATE_NO_WINDOW` to avoid console flashes.
- Child shells can spawn grandchildren. Use a per-session Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` plus `TerminateJobObject` / child kill on close, and close all sessions when the window is destroyed.
- `portable-pty` command resolution and environment: set `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=rterminal`; start in the user profile directory; never build commands through a shell string.

## 4. Conventions

- Language: TypeScript (strict) + Rust 2021. No frontend framework; Vite only.
- Colors and spacing use CSS custom properties in `src/styles.css`.
- All frontend-to-backend calls go through `src/api.ts`; all Tauri event names are constants there.
- Backend errors are plain, user-readable strings. Commands validate IDs, dimensions, and URLs.
- No secrets, no telemetry, no outbound network calls at runtime. The only network surface is the opt-in loopback control API plus user-clicked links.
- Commit style: imperative summary, one logical change per commit.

## 5. Key Paths

- `AGENT.md` — this brief, plan, and knowledge base.
- `src-tauri/src/lib.rs` — Tauri setup, commands, window cleanup, control state wiring.
- `src-tauri/src/control.rs` — loopback control API, auth, discovery, offscreen screenshot.
- `src-tauri/src/pty.rs` — PTY session manager and output batching.
- `src-tauri/src/shells.rs` — shell catalog and launch args.
- `src-tauri/src/elevation.rs` — UAC launch and token check.
- `src-tauri/tauri.conf.json` — window, bundle, and build configuration.
- `src-tauri/capabilities/default.json` — window/event permissions.
- `src/app.ts`, `src/terminal.ts`, `src/api.ts`, `src/styles.css` — frontend.
- `src/assets/fonts/` — bundled JetBrains Mono and license.
- `tools/rtctl.py` — standard-library client for the control API.

## 6. Progress Log

- [x] Scope confirmed with product owner.
- [x] Plan and initial knowledge base created. Plan approved before app code.
- [x] Baseline project scaffold: Vite 8 + TypeScript 5.9 + Tauri 2.13, icons, bundled JetBrains Mono, custom frameless window config. `npm run build` passes.
- [x] Rust backend: shells, PTY manager, batched output, Job Object cleanup, elevation, clipboard, URL opening. 22 unit tests pass.
- [x] Frontend shell: custom title bar, tabs, shell picker, admin action, xterm.js (Fit/WebGL/Search/Web Links), shortcuts, search bar, toasts. TypeScript and Vite build pass.
- [x] Fixed terminal rendering: imported `@xterm/xterm/css/xterm.css`, fixed title bar icon markup, enabled proposed API for search decorations, and kept WebView2 painting while covered.
- [x] Control API (loopback HTTP, opt-in) with offscreen screenshots and `tools/rtctl.py`. Verified state, input, tabs, shortcuts, menu, search, screenshots, auth (401/403), disabled-by-default, and last-tab clean close. 26 Rust unit tests pass; TypeScript/Vite build passes.
- [x] Release build (`npx tauri build`): `src-tauri/target/release/rterminal.exe`, `src-tauri/target/release/bundle/nsis/rterminal_0.1.0_x64-setup.exe`, `src-tauri/target/release/bundle/msi/rterminal_0.1.0_x64_en-US.msi`. Release exe smoke-tested through the control API (PowerShell I/O, offscreen PNG, WSL-missing tab, last-tab close with exit code 0, discovery file removed).
- [x] Final audit performed once. Fixed findings: minimized screenshot returns 409 instead of a tiny PNG; oversized bodies are drained and return 413 JSON; diagnostics console wrapper only installs when `--control` is active; exited PTY sessions are pruned from the manager after the exit event so ConPTY handles are released.
- [ ] Live checks that this machine cannot provide: standard-user (non-elevated) UI and Admin button, real UAC approve/cancel, clipboard copy/paste, physical window resize, installer run, link click. The app runs elevated here and focus changes are not allowed.
- [ ] Deferred refactors (not bugs): split `src/app.ts` and `src-tauri/src/control.rs` into smaller modules, add frontend Vitest tests, derive frontend shell fallbacks from bootstrap metadata.

## 7. Troubleshooting Lessons

- Tauri 2 `AppHandle` implements `Emitter`; event payloads must be `Clone + Serialize`.
- In `windows-sys` 0.61, `OpenProcessToken` is in `Win32::System::Threading`, not `Win32::Security`.
- `cargo test ... | tail` hides the cargo exit code in bash. Capture `PIPESTATUS` or redirect to a log and read `$?`.
- xterm.js `FitAddon` subtracts padding from the `.xterm` element, not from its parent. Put terminal padding on `.xterm` so proposed rows and columns stay exact.
- xterm.js 6 does not inject its base stylesheet. Import `@xterm/xterm/css/xterm.css`. Without it, WebGL text was invisible and helper/measure elements showed up as stray repeated letters at the top-left.
- `SearchAddon` result indexes are 0-based; `onDidChangeResults` fires only when decorations are requested. Decorations also require `allowProposedApi: true`; otherwise search throws "You must set the allowProposedApi option to true".
- `PrintWindow` lives in `windows_sys::Win32::Storage::Xps` in windows-sys 0.61 (feature `Win32_Storage_Xps`), not in WindowsAndMessaging or Gdi.
- The output batcher must return as soon as its deadline passes. Otherwise a continuous burst can keep growing local batches and delay every emit.
- Headless `--control` launches from a shell subshell die when that shell exits. Launch the app with a persistent background process; otherwise the discovery file can be left stale (now pruned on next start).
- Windows PowerShell/PSReadLine sends `ESC[6n` (DSR) at startup; xterm handles cursor position queries, but wait until the first prompt appears before sending API input to avoid a startup race.
- `PrintWindow` on a minimized window returns a tiny 144×19 image with HTTP 200. Check `IsIconic` first and return 409 with a clear message.
- Closing a socket while request-body bytes are unread sends a TCP RST on Windows, so the client sees an empty reply. Drain the declared body (bounded) before writing a 413.
- The emitter thread removes an exited session from `PtyManager.sessions` after emitting `pty://exit` and closes its handles. The tab stays open with final output, but ConPTY resources are released. `close_session` remains idempotent for already-pruned sessions.
- `console.warn`/`console.error` and window error hooks are wrapped only when `--control` is active; normal launches keep clean console behavior.
- `rtctl.py shot` prints `Screenshot failed (HTTP 409): ...` when the window is minimized.
