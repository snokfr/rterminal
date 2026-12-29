import type { ShellInfo } from "./api";

export const powershellShell: ShellInfo = {
  id: "powershell",
  kind: "powershell",
  label: "PowerShell",
  detail: "pwsh.exe",
  wslDistro: null,
};

export const cmdShell: ShellInfo = {
  id: "cmd",
  kind: "cmd",
  label: "Command Prompt",
  detail: "cmd.exe",
  wslDistro: null,
};

export const wslDefaultShell: ShellInfo = {
  id: "wsl",
  kind: "wsl",
  label: "WSL",
  detail: "Default distribution",
  wslDistro: null,
};

export const ubuntuShell: ShellInfo = {
  id: "wsl:Ubuntu",
  kind: "wsl",
  label: "Ubuntu",
  detail: "WSL distribution",
  wslDistro: "Ubuntu",
};

/** Four-shell catalog used by menu and admin-slot tests. */
export const menuShells: ShellInfo[] = [powershellShell, cmdShell, ubuntuShell];

/** Full catalog with a default WSL entry used by shell lookup and control tests. */
export const testShells: ShellInfo[] = [powershellShell, cmdShell, wslDefaultShell, ubuntuShell];
