// @vitest-environment node
import { describe, expect, it } from "vitest";
import { controlTabSnapshots, terminalTextSnapshot } from "./tab-snapshots";
import { fakeTab, powershellShell } from "./test-fixtures";

describe("terminalTextSnapshot", () => {
  it("returns the last lines with cursor metadata and trims trailing blanks", () => {
    const tab = fakeTab({ lines: ["one", "two", "three", ""], selection: "two" });

    expect(terminalTextSnapshot(tab, 2)).toMatchObject({
      tabId: "t1",
      title: "Command Prompt",
      state: "running",
      exitCode: null,
      cols: 80,
      rows: 24,
      totalLines: 4,
      startLine: 1,
      cursorX: 4,
      cursorY: 2,
      viewportY: 1,
      baseY: 0,
      hasSelection: true,
      selection: "two",
      text: "two\nthree",
    });
    expect(terminalTextSnapshot(tab, 10)).toMatchObject({
      startLine: 0,
      text: "one\ntwo\nthree",
    });
    expect(terminalTextSnapshot(tab, 0)).toMatchObject({ startLine: 3, text: "" });
  });
});

describe("controlTabSnapshots", () => {
  it("maps tab state, shell metadata, sizes, and active/selection flags", () => {
    const first = fakeTab({ id: "t1", selection: "pick" });
    const second = fakeTab({
      id: "t2",
      title: "PowerShell",
      shell: powershellShell,
      state: "exited",
    });

    expect(controlTabSnapshots([first, second], "t1")).toEqual([
      {
        id: "t1",
        title: "Command Prompt",
        shellId: "cmd",
        shellKind: "cmd",
        shellLabel: "Command Prompt",
        shellDetail: "cmd.exe",
        wslDistro: null,
        state: "running",
        exitCode: null,
        active: true,
        cols: 80,
        rows: 24,
        sentCols: 70,
        sentRows: 20,
        hasSelection: true,
      },
      {
        id: "t2",
        title: "PowerShell",
        shellId: "powershell",
        shellKind: "powershell",
        shellLabel: "PowerShell",
        shellDetail: "pwsh.exe",
        wslDistro: null,
        state: "exited",
        exitCode: null,
        active: false,
        cols: 80,
        rows: 24,
        sentCols: 70,
        sentRows: 20,
        hasSelection: false,
      },
    ]);
  });
});
