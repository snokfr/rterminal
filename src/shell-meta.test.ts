// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ShellInfo } from "./api";
import { defaultLaunch, findShell, launchForShell, titleForShell } from "./shell-meta";

const powershell: ShellInfo = {
  id: "powershell",
  kind: "powershell",
  label: "PowerShell",
  detail: "pwsh.exe",
  wslDistro: null,
};
const cmd: ShellInfo = {
  id: "cmd",
  kind: "cmd",
  label: "Command Prompt",
  detail: "cmd.exe",
  wslDistro: null,
};
const wslDefault: ShellInfo = {
  id: "wsl",
  kind: "wsl",
  label: "WSL",
  detail: "Default distribution",
  wslDistro: null,
};
const ubuntu: ShellInfo = {
  id: "wsl:Ubuntu",
  kind: "wsl",
  label: "Ubuntu",
  detail: "WSL distribution",
  wslDistro: "Ubuntu",
};
const shells = [powershell, cmd, wslDefault, ubuntu];

describe("shell-meta", () => {
  it("builds launch requests straight from catalog entries", () => {
    expect(launchForShell(ubuntu)).toEqual({ shellId: "wsl:Ubuntu", wslDistro: "Ubuntu" });
    expect(launchForShell(cmd)).toEqual({ shellId: "cmd", wslDistro: null });
  });

  it("prefers PowerShell for the first tab and falls back to the first entry", () => {
    expect(defaultLaunch(shells)).toEqual({ shellId: "powershell", wslDistro: null });
    expect(defaultLaunch([cmd, wslDefault])).toEqual({ shellId: "cmd", wslDistro: null });
    expect(defaultLaunch([])).toBeNull();
  });

  it("finds shells by catalog id", () => {
    expect(findShell(shells, { shellId: "cmd", wslDistro: null })).toBe(cmd);
    expect(findShell(shells, { shellId: "wsl", wslDistro: null })).toBe(wslDefault);
    expect(findShell(shells, { shellId: "wsl:Ubuntu", wslDistro: "Ubuntu" })).toBe(ubuntu);
  });

  it("finds a WSL distro even when the launch uses the generic wsl id", () => {
    expect(findShell(shells, { shellId: "wsl", wslDistro: "Ubuntu" })).toBe(ubuntu);
  });

  it("does not invent shell metadata for entries missing from the catalog", () => {
    expect(findShell(shells, { shellId: "wsl", wslDistro: "Missing" })).toBeUndefined();
    expect(findShell(shells, { shellId: "wsl:Missing", wslDistro: "Missing" })).toBeUndefined();
    expect(findShell(shells, { shellId: "nushell", wslDistro: null })).toBeUndefined();
    expect(findShell([cmd], { shellId: "powershell", wslDistro: null })).toBeUndefined();
  });

  it("derives tab titles from catalog data", () => {
    expect(titleForShell(cmd)).toBe("Command Prompt");
    expect(titleForShell(wslDefault)).toBe("WSL");
    expect(titleForShell(ubuntu)).toBe("WSL · Ubuntu");
  });
});
