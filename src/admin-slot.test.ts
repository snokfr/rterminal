import { describe, expect, it } from "vitest";
import { renderAdminSlot } from "./admin-slot";
import { menuShells as shells } from "./test-fixtures";

function setup(): HTMLElement {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  return container;
}

describe("renderAdminSlot", () => {
  it("shows the Administrator badge and a Standard button when elevated", () => {
    const container = setup();
    renderAdminSlot(container, true, shells, { shellId: "cmd", wslDistro: null });
    const badge = container.querySelector<HTMLElement>(".admin-badge");
    expect(badge?.textContent).toContain("Administrator");
    expect(badge?.querySelector(".icon")).not.toBeNull();
    expect(badge?.title).toContain("administrator rights");
    expect(container.querySelector("#admin-btn")).toBeNull();

    const standard = container.querySelector<HTMLButtonElement>("#standard-btn");
    expect(standard?.textContent).toContain("No admin");
    expect(standard?.title).toBe(
      "Open a new window without administrator rights with Command Prompt (runas)",
    );
    expect(standard?.getAttribute("aria-label")).toBe(
      "Open a new window without administrator rights with Command Prompt",
    );
    expect(standard?.querySelector(".icon")).not.toBeNull();
  });

  it("names the active WSL distro on the Standard button", () => {
    const container = setup();
    renderAdminSlot(container, true, shells, { shellId: "wsl", wslDistro: "Ubuntu" });
    expect(container.querySelector<HTMLButtonElement>("#standard-btn")?.title).toBe(
      "Open a new window without administrator rights with WSL · Ubuntu (runas)",
    );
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
