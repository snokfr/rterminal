// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { bootApp, type BootDeps } from "./boot";

function setup(overrides: Partial<BootDeps> = {}) {
  const deps: BootDeps = {
    initApp: vi.fn(async () => undefined),
    showWindow: vi.fn(async () => undefined),
    focusWindow: vi.fn(async () => undefined),
    renderFatal: vi.fn(),
    signalReady: vi.fn(async () => undefined),
    signalFailed: vi.fn(async () => undefined),
    logError: vi.fn(),
    ...overrides,
  };
  return deps;
}

describe("bootApp", () => {
  it("signals ready after a healthy init, show, and focus", async () => {
    const deps = setup();
    await expect(bootApp(deps)).resolves.toBe(true);
    expect(deps.initApp).toHaveBeenCalledTimes(1);
    expect(deps.showWindow).toHaveBeenCalledTimes(1);
    expect(deps.focusWindow).toHaveBeenCalledTimes(1);
    expect(deps.signalReady).toHaveBeenCalledTimes(1);
    expect(deps.signalFailed).not.toHaveBeenCalled();
    expect(deps.renderFatal).not.toHaveBeenCalled();
    expect(deps.logError).not.toHaveBeenCalled();
  });

  it("renders the fatal screen and signals failed when app init throws", async () => {
    const deps = setup({
      initApp: vi.fn(async () => {
        throw new Error("no usable shell");
      }),
    });
    await expect(bootApp(deps)).resolves.toBe(false);
    expect(deps.renderFatal).toHaveBeenCalledWith("no usable shell");
    expect(deps.showWindow).toHaveBeenCalledTimes(1);
    expect(deps.focusWindow).toHaveBeenCalledTimes(1);
    expect(deps.signalFailed).toHaveBeenCalledTimes(1);
    expect(deps.signalReady).not.toHaveBeenCalled();
    expect(deps.logError).toHaveBeenCalledWith("rterminal startup failed.", expect.any(Error));
  });

  it("signals failed when the window cannot be shown", async () => {
    const deps = setup({
      showWindow: vi.fn(async () => {
        throw new Error("show failed");
      }),
    });
    await expect(bootApp(deps)).resolves.toBe(false);
    expect(deps.signalFailed).toHaveBeenCalledTimes(1);
    expect(deps.signalReady).not.toHaveBeenCalled();
    expect(deps.logError).toHaveBeenCalledWith(
      "Could not show the rterminal window.",
      expect.any(Error),
    );
  });

  it("still signals ready when only focusing the shown window fails", async () => {
    const deps = setup({
      focusWindow: vi.fn(async () => {
        throw new Error("focus failed");
      }),
    });
    await expect(bootApp(deps)).resolves.toBe(true);
    expect(deps.signalReady).toHaveBeenCalledTimes(1);
    expect(deps.signalFailed).not.toHaveBeenCalled();
    expect(deps.logError).toHaveBeenCalledWith(
      "Could not focus the rterminal window.",
      expect.any(Error),
    );
  });

  it("still signals failed when rendering the fatal screen throws", async () => {
    const deps = setup({
      initApp: vi.fn(async () => {
        throw new Error("init failed");
      }),
      renderFatal: vi.fn(() => {
        throw new Error("render failed");
      }),
    });
    await expect(bootApp(deps)).resolves.toBe(false);
    expect(deps.signalFailed).toHaveBeenCalledTimes(1);
    expect(deps.signalReady).not.toHaveBeenCalled();
    expect(deps.logError).toHaveBeenCalledWith(
      "Could not render the startup error.",
      expect.any(Error),
    );
  });

  it("logs signal errors without throwing", async () => {
    const deps = setup({
      signalReady: vi.fn(async () => {
        throw new Error("event gone");
      }),
    });
    await expect(bootApp(deps)).resolves.toBe(true);
    expect(deps.logError).toHaveBeenCalledWith("Could not signal launch status.", expect.any(Error));
  });
});
