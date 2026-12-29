// @vitest-environment node
import { describe, expect, it } from "vitest";
import { defaultLaunch, findShell, launchForShell, titleForShell } from "./shell-meta";
import {
  cmdShell as cmd,
  testShells as shells,
  ubuntuShell as ubuntu,
  wslDefaultShell as wslDefault,
} from "./test-fixtures";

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
