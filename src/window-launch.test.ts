// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { WindowLauncher, type LaunchApi } from "./window-launch";

function setup() {
  const notify = vi.fn();
  const api: LaunchApi = {
    elevateShell: vi.fn(async () => undefined),
    deelevateShell: vi.fn(async () => undefined),
  };
  const launcher = new WindowLauncher(notify, api);
  return { notify, api, launcher };
}

describe("WindowLauncher", () => {
  it("requests an elevated window and reports success", async () => {
    const h = setup();
    await expect(h.launcher.elevate({ shellId: "cmd", wslDistro: null })).resolves.toBe(true);
    expect(h.api.elevateShell).toHaveBeenCalledWith("cmd", null);
    expect(h.notify).toHaveBeenCalledWith("Opened a new administrator window.", "success");
  });

  it("requests a standard window with the selected WSL distro", async () => {
    const h = setup();
    await expect(
      h.launcher.deelevate({ shellId: "wsl", wslDistro: "Ubuntu 24.04" }),
    ).resolves.toBe(true);
    expect(h.api.deelevateShell).toHaveBeenCalledWith("wsl", "Ubuntu 24.04");
    expect(h.notify).toHaveBeenCalledWith(
      "Opened a new window without administrator rights.",
      "success",
    );
  });

  it("reports errors and shows a cancelled UAC prompt as info", async () => {
    const h = setup();
    vi.mocked(h.api.elevateShell).mockRejectedValueOnce(
      new Error("UAC prompt was cancelled. No elevated window was opened."),
    );
    await expect(h.launcher.elevate({ shellId: "cmd", wslDistro: null })).resolves.toBe(false);
    expect(h.notify).toHaveBeenLastCalledWith(
      "UAC prompt was cancelled. No elevated window was opened.",
      "info",
    );

    vi.mocked(h.api.deelevateShell).mockRejectedValueOnce(new Error("cancel failed"));
    await expect(h.launcher.deelevate({ shellId: "cmd", wslDistro: null })).resolves.toBe(false);
    expect(h.notify).toHaveBeenLastCalledWith("cancel failed", "error");
  });

  it("ignores another request while one window launch is still in flight", async () => {
    const h = setup();
    let resolveFirst!: () => void;
    vi.mocked(h.api.elevateShell).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const first = h.launcher.elevate({ shellId: "cmd", wslDistro: null });
    await expect(h.launcher.elevate({ shellId: "cmd", wslDistro: null })).resolves.toBe(false);
    expect(h.api.elevateShell).toHaveBeenCalledTimes(1);

    resolveFirst();
    await expect(first).resolves.toBe(true);
    await expect(h.launcher.deelevate({ shellId: "cmd", wslDistro: null })).resolves.toBe(true);
    expect(h.api.deelevateShell).toHaveBeenCalledTimes(1);
  });
});
