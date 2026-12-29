import type { ControlTabInfo } from "./control-bridge";
import type { Tab } from "./tabs";

/** Last `maxLines` lines of a tab's terminal buffer with cursor metadata. */
export function terminalTextSnapshot(tab: Tab, maxLines: number): Record<string, unknown> {
  const buffer = tab.view.term.buffer.active;
  const total = buffer.length;
  const allLines: string[] = [];
  for (let i = 0; i < total; i += 1) {
    allLines.push(buffer.getLine(i)?.translateToString(true) ?? "");
  }
  while (allLines.length > 0 && allLines[allLines.length - 1] === "") {
    allLines.pop();
  }
  const start = Math.max(0, allLines.length - maxLines);
  const lines = allLines.slice(start);
  return {
    tabId: tab.id,
    title: tab.title,
    state: tab.state,
    exitCode: tab.exitCode,
    cols: tab.view.cols,
    rows: tab.view.rows,
    totalLines: total,
    startLine: start,
    cursorX: buffer.cursorX,
    cursorY: buffer.cursorY,
    viewportY: buffer.viewportY,
    baseY: buffer.baseY,
    hasSelection: tab.view.hasSelection(),
    selection: tab.view.getSelection(),
    text: lines.join("\n"),
  };
}

/** Tab snapshots for the control API state action. */
export function controlTabSnapshots(
  tabs: readonly Tab[],
  activeId: string | null,
): ControlTabInfo[] {
  return tabs.map((tab) => ({
    id: tab.id,
    title: tab.title,
    shellId: tab.shell.id,
    shellKind: tab.shell.kind,
    shellLabel: tab.shell.label,
    shellDetail: tab.shell.detail,
    wslDistro: tab.shell.wslDistro,
    state: tab.state,
    exitCode: tab.exitCode,
    active: tab.id === activeId,
    cols: tab.view.cols,
    rows: tab.view.rows,
    sentCols: tab.sentCols,
    sentRows: tab.sentRows,
    hasSelection: tab.view.hasSelection(),
  }));
}
