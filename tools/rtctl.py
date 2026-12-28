#!/usr/bin/env python3
"""Tiny client for rterminal's opt-in loopback control API.

Start rterminal with `--control` or `RTERMINAL_CONTROL=1`, then run:
  python tools/rtctl.py state
  python tools/rtctl.py text --max-lines 200
  python tools/rtctl.py shot --out shot.png
  python tools/rtctl.py action new_tab --args '{"shellId":"cmd"}'
  python tools/rtctl.py action send_text --args '{"text":"dir","appendNewline":true}'

The API bridge lives in src-tauri/src/control.rs and the page-side actions in src/app.ts.
Only the Python standard library is used.
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path


def discovery_dir() -> Path:
    override = os.environ.get("RTERMINAL_CONTROL_DIR")
    if override:
        return Path(override)
    local = os.environ.get("LOCALAPPDATA")
    if local:
        return Path(local) / "rterminal" / "control"
    return Path(tempfile.gettempdir()) / "rterminal-control"


def load_instances() -> list[dict]:
    instances = []
    for path in glob.glob(str(discovery_dir() / "*.json")):
        try:
            with open(path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
            if data.get("app") == "rterminal" and data.get("port") and data.get("token"):
                data["_file"] = path
                instances.append(data)
        except (OSError, ValueError):
            continue
    return instances


def pick_instance(pid: int | None) -> dict:
    candidates = load_instances()
    if pid is not None:
        candidates = [item for item in candidates if item.get("pid") == pid]
    instances = []
    for item in candidates:
        try:
            status, _, payload = call(item, "GET", "/v1/health", timeout=1.5)
            if status == 200 and json.loads(payload.decode("utf-8")).get("ok"):
                instances.append(item)
        except (SystemExit, ValueError, OSError):
            continue  # Stale discovery file from a closed or crashed instance.
    if not instances:
        raise SystemExit("No reachable rterminal control API instance found. Start rterminal with --control.")
    if len(instances) > 1:
        listing = ", ".join(f"{item['pid']} ({item.get('title', 'rterminal')})" for item in instances)
        raise SystemExit(f"Several instances are running: {listing}. Pass --pid.")
    return instances[0]


def call(instance: dict, method: str, path: str, body: dict | None = None, timeout: float = 20) -> tuple[int, str, bytes]:
    url = f"http://127.0.0.1:{instance['port']}{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(
        url,
        method=method,
        data=data,
        headers={
            "Authorization": f"Bearer {instance['token']}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.headers.get("Content-Type", ""), response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.headers.get("Content-Type", ""), error.read()
    except urllib.error.URLError as error:
        raise SystemExit(f"Could not reach rterminal pid {instance['pid']} at {url}: {error.reason}")


def print_json(data: object) -> None:
    print(json.dumps(data, indent=2, ensure_ascii=True))


def ensure_ok(status: int, payload: bytes) -> dict:
    try:
        parsed = json.loads(payload.decode("utf-8"))
    except ValueError:
        raise SystemExit(f"HTTP {status}: invalid JSON response")
    if status != 200 or not parsed.get("ok"):
        raise SystemExit(f"HTTP {status}: {parsed.get('error', 'request failed')}")
    return parsed


def main() -> int:
    parser = argparse.ArgumentParser(description="Control a running rterminal instance.")
    parser.add_argument("--pid", type=int, help="rterminal process id (needed when several are running)")
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("health", help="Show API health")
    commands.add_parser("state", help="Show app, tab, menu, search, and window state")

    text = commands.add_parser("text", help="Print terminal buffer text from the active or selected tab")
    text.add_argument("--tab", dest="tab_id", help="Tab id")
    text.add_argument("--max-lines", type=int, default=2000, help="Maximum trailing buffer lines (default 2000)")

    shot = commands.add_parser("shot", help="Save an offscreen PNG screenshot of the window")
    shot.add_argument("--out", help="Output PNG path (default: %%TEMP%%/rterminal-shot.png)")

    action = commands.add_parser("action", help="Run a page action (new_tab, close_tab, select_tab, send_text, shortcut, search, menu)")
    action.add_argument("name")
    action.add_argument("--args", default="{}", help="JSON object with action arguments")

    args = parser.parse_args()
    instance = pick_instance(args.pid)

    if args.command == "health":
        status, _, payload = call(instance, "GET", "/v1/health")
        print_json(ensure_ok(status, payload))
        return 0

    if args.command == "state":
        status, _, payload = call(instance, "GET", "/v1/state")
        print_json(ensure_ok(status, payload)["data"])
        return 0

    if args.command == "text":
        body_args = {"maxLines": args.max_lines}
        if args.tab_id:
            body_args["tabId"] = args.tab_id
        status, _, payload = call(instance, "POST", "/v1/action", {"action": "terminal_text", "args": body_args})
        data = ensure_ok(status, payload)["data"]
        meta = {key: value for key, value in data.items() if key != "text"}
        print(f"# {json.dumps(meta, ensure_ascii=True)}")
        print(data.get("text", ""))
        return 0

    if args.command == "shot":
        out_path = Path(args.out) if args.out else Path(tempfile.gettempdir()) / "rterminal-shot.png"
        status, content_type, payload = call(instance, "GET", "/v1/screenshot")
        if status != 200 or not content_type.startswith("image/png"):
            try:
                message = json.loads(payload.decode("utf-8")).get("error", payload.decode("utf-8", "replace"))
            except ValueError:
                message = payload.decode("utf-8", "replace")
            raise SystemExit(f"Screenshot failed (HTTP {status}): {message}")
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(payload)
        print_json({"ok": True, "path": str(out_path), "bytes": len(payload)})
        return 0

    if args.command == "action":
        try:
            action_args = json.loads(args.args)
        except ValueError as error:
            raise SystemExit(f"--args must be valid JSON: {error}")
        if not isinstance(action_args, dict):
            raise SystemExit("--args must be a JSON object")
        status, _, payload = call(instance, "POST", "/v1/action", {"action": args.name, "args": action_args})
        print_json(ensure_ok(status, payload)["data"])
        return 0

    return 2


if __name__ == "__main__":
    sys.exit(main())
