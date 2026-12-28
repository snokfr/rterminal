import { describe, expect, it } from "vitest";
import { renderAdminSlot } from "./admin-slot";
import type { ShellInfo } from "./api";

const shells: ShellInfo[] = [
  { id: "powershell", kind: "powershell", label: "PowerShell", detail: "pwsh.exe", wslDistro: null },
  { id: "cmd", kind: "cmd", label: "Command Prompt", detail: "cmd.exe", wslDistro: null },
  { id: "wsl:Ubuntu", kind: "wsl", label: "Ubuntu", detail: "WSL distribution", wslDistro: "Ubuntu" },
];

function setup(): HTMLElement {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  return container;
}

describe("renderAdminSlot", () => {
  it("shows the Administrator badge with no Admin button when elevated", () => {
    const container = setup();
    renderAdminSlot(container, true, shells, { shellId: "cmd", wslDistro: null });
    const badge = container.querySelector<HTMLElement>(".admin-badge");
    expect(badge?.textContent).toContain("Administrator");
    expect(badge?.querySelector(".icon")).not.toBeNull();
    expect(badge?.title).toContain("administrator rights");
    expect(container.querySelector("#admin-btn")).toBeNull();
  });

  it("shows the Admin button for a standard user with the active shell title", () => {
    const container = setup();
    renderAdminSlot(container, false, shells, { shellId: "cmd", wslDistro: null });
    const button = container.querySelector<HTMLButtonElement>("#admin-btn");
    expect(button?.textContent).toContain("Admin");
    expect(button?.title).toBe(
      "Open a new elevated window with Command Prompt (UAC prompt)",
    );
    expect(button?.getAttribute("aria-label")).toBe(
      "Open a new administrator window with Command Prompt",
    );
    expect(container.querySelector(".admin-badge")).toBeNull();
  });

  it("uses the catalog label for WSL distributions and a generic fallback for none", () => {
    const container = setup();
    renderAdminSlot(container, false, shells, { shellId: "wsl", wslDistro: "Ubuntu" });
    expect(container.querySelector<HTMLButtonElement>("#admin-btn")?.title).toContain(
      "with WSL · Ubuntu (UAC prompt)",
    );

    renderAdminSlot(container, false, shells, { shellId: "wsl", wslDistro: "Missing" });
    expect(container.querySelector<HTMLButtonElement>("#admin-btn")?.title).toBe(
      "Open a new elevated window with the selected shell (UAC prompt)",
    );

    renderAdminSlot(container, false, shells, null);
    expect(container.querySelector<HTMLButtonElement>("#admin-btn")?.title).toBe(
      "Open a new elevated window with the selected shell (UAC prompt)",
    );
  });
});
