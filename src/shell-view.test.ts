import { describe, expect, it } from "vitest";
import { mountAppShell } from "./shell-view";

describe("mountAppShell", () => {
  it("mounts the title bar, workspace, search bar, toast stack, and menu", () => {
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const el = mountAppShell(root);

    expect(el.shell.id).toBe("app-shell");
    expect(el.shell.parentElement).toBe(root);
    expect(el.tabs.getAttribute("role")).toBe("tablist");
    expect(el.newTabBtn.title).toBe("New tab");
    expect(el.menuBtn.getAttribute("aria-haspopup")).toBe("menu");
    expect(el.adminSlot.parentElement?.classList.contains("titlebar")).toBe(true);
    expect(el.minBtn.getAttribute("aria-label")).toBe("Minimize");
    expect(el.maxBtn.getAttribute("aria-label")).toBe("Maximize");
    expect(el.closeBtn.getAttribute("aria-label")).toBe("Close");
    expect(el.searchBar.hidden).toBe(true);
    expect(el.searchInput.placeholder).toBe("Find in terminal");
    expect(el.searchPrev.getAttribute("aria-label")).toBe("Previous match");
    expect(el.searchNext.getAttribute("aria-label")).toBe("Next match");
    expect(el.searchClose.getAttribute("aria-label")).toBe("Close search");
    expect(el.toastStack.getAttribute("aria-live")).toBe("polite");
    expect(el.menu.hidden).toBe(true);
    expect(el.menu.getAttribute("role")).toBe("menu");
    expect(root.querySelectorAll("svg").length).toBeGreaterThan(0);
  });

  it("replaces old content instead of appending a second shell", () => {
    const root = document.createElement("div");
    root.innerHTML = `<p id="old">old</p>`;
    document.body.replaceChildren(root);

    mountAppShell(root);

    expect(root.querySelector("#old")).toBeNull();
    expect(root.querySelectorAll("#app-shell")).toHaveLength(1);
  });
});
