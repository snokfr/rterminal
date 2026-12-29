// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import {
  isBenignSessionError,
  resizeSession as sendResize,
  writeSessionInput,
} from "./tab-session";

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.spyOn(api, "writeSession").mockResolvedValue(undefined);
  vi.spyOn(api, "resizeSession").mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("tab-session I/O helpers", () => {
  it("recognizes closed-session errors without hiding other failures", () => {
    expect(isBenignSessionError("The session has ended.")).toBe(true);
    expect(isBenignSessionError("SESSION NOT FOUND")).toBe(true);
    expect(isBenignSessionError("Access is denied.")).toBe(false);
  });

  it("sends data to the PTY session and skips empty data", async () => {
    const notify = vi.fn();
    writeSessionInput("t1", "", () => true, notify);
    writeSessionInput("t1", "dir\r", () => true, notify);
    await flush();

    expect(api.writeSession).toHaveBeenCalledTimes(1);
    expect(api.writeSession).toHaveBeenCalledWith("t1", "dir\r");
    expect(notify).not.toHaveBeenCalled();
  });

  it("reports unexpected write errors only for the current tab", async () => {
    const notify = vi.fn();
    vi.mocked(api.writeSession).mockRejectedValueOnce(new Error("pipe closed"));
    writeSessionInput("t1", "x", () => true, notify);
    await flush();
    expect(notify).toHaveBeenCalledWith("Could not send input to the shell: pipe closed");

    notify.mockClear();
    vi.mocked(api.writeSession).mockRejectedValueOnce(new Error("session not found"));
    writeSessionInput("t1", "x", () => true, notify);
    await flush();
    expect(notify).not.toHaveBeenCalled();

    vi.mocked(api.writeSession).mockRejectedValueOnce(new Error("stale tab"));
    writeSessionInput("t1", "x", () => false, notify);
    await flush();
    expect(notify).not.toHaveBeenCalled();
  });

  it("sends resizes and logs only unexpected resize errors", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    sendResize("t1", 100, 30);
    await flush();
    expect(api.resizeSession).toHaveBeenCalledWith("t1", 100, 30);
    expect(warn).not.toHaveBeenCalled();

    vi.mocked(api.resizeSession).mockRejectedValueOnce(new Error("session has ended"));
    sendResize("t1", 90, 25);
    await flush();
    expect(warn).not.toHaveBeenCalled();

    vi.mocked(api.resizeSession).mockRejectedValueOnce(new Error("invalid size"));
    sendResize("t1", 0, 0);
    await flush();
    expect(warn).toHaveBeenCalledWith("Terminal resize failed.", "invalid size");
  });
});
