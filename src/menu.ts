import type { ShellInfo } from "./api";
import { icons } from "./icons";
import { iconSpan, shellKindIcon } from "./ui";

export interface MenuElements {
  menu: HTMLElement;
  button: HTMLButtonElement;
}

export interface MenuItemInfo {
  index: number;
  shellId: string;
  wslDistro: string | null;
  action: string;
  label: string;
  detail: string;
}

export interface MenuState {
  open: boolean;
  items: MenuItemInfo[];
}

export interface MenuPick {
  shellId: string | null;
  wslDistro: string | null;
  action: string;
}

export type MenuLaunchMode = "new-tab" | "elevate" | "deelevate";

export interface ShellMenuHost {
  shells(): readonly ShellInfo[];
  isElevated(): boolean;
  version(): string;
  /** Open a new tab, an elevated window, or a window without admin rights. */
  onSelectShell(shell: ShellInfo, mode: MenuLaunchMode): void;
}

/** Owns the shell picker popup: rendering, keyboard navigation, and item actions. */
export class ShellMenu {
  private openState = false;
  private itemEls: HTMLButtonElement[] = [];

  constructor(
    private readonly el: MenuElements,
    private readonly host: ShellMenuHost,
  ) {}

  bind(): void {
    this.el.menu.addEventListener("click", this.onClick);
    this.el.menu.addEventListener("keydown", this.onKeyDown);
    document.addEventListener("pointerdown", this.onDocumentPointerDown, true);
  }

  destroy(): void {
    this.el.menu.removeEventListener("click", this.onClick);
    this.el.menu.removeEventListener("keydown", this.onKeyDown);
    document.removeEventListener("pointerdown", this.onDocumentPointerDown, true);
  }

  isOpen(): boolean {
    return this.openState;
  }

  state(): MenuState {
    const items: MenuItemInfo[] = this.openState
      ? this.itemEls.map((item, index) => ({
          index,
          shellId: item.dataset.shellId ?? "",
          wslDistro: item.dataset.wslDistro || null,
          action: item.dataset.action ?? "",
          label: item.querySelector(".menu-item-label")?.textContent ?? "",
          detail: item.querySelector(".menu-item-detail")?.textContent ?? "",
        }))
      : [];
    return { open: this.openState, items };
  }

  toggle(): void {
    if (this.openState) {
      this.close(false);
    } else {
      this.open();
    }
  }

  open(): void {
    if (this.openState) {
      return;
    }
    this.render();
    this.el.menu.hidden = false;
    this.openState = true;
    this.el.button.classList.add("is-open");
    this.el.button.setAttribute("aria-expanded", "true");

    const rect = this.el.button.getBoundingClientRect();
    const menuWidth = this.el.menu.offsetWidth;
    const maxLeft = Math.max(8, window.innerWidth - menuWidth - 8);
    const left = Math.min(Math.max(8, rect.left), maxLeft);
    this.el.menu.style.left = `${Math.round(left)}px`;
    this.el.menu.style.top = `${Math.round(rect.bottom + 7)}px`;

    this.itemEls = Array.from(
      this.el.menu.querySelectorAll<HTMLButtonElement>(".menu-item"),
    );
    this.itemEls[0]?.focus({ preventScroll: true });
  }

  close(focusButton: boolean): void {
    if (!this.openState) {
      return;
    }
    this.openState = false;
    this.itemEls = [];
    this.el.menu.hidden = true;
    this.el.button.classList.remove("is-open");
    this.el.button.setAttribute("aria-expanded", "false");
    if (focusButton) {
      this.el.button.focus({ preventScroll: true });
    }
  }

  /** Find a rendered menu item, then run it as if it were clicked. */
  pick(filters: MenuPick): void {
    if (!this.openState) {
      throw new Error("Open the menu before picking an item.");
    }
    const item = Array.from(
      this.el.menu.querySelectorAll<HTMLButtonElement>(".menu-item"),
    ).find(
      (candidate) =>
        candidate.dataset.action === filters.action &&
        (filters.shellId === null || candidate.dataset.shellId === filters.shellId) &&
        (filters.wslDistro === null ||
          (candidate.dataset.wslDistro || null) === filters.wslDistro),
    );
    if (!item) {
      throw new Error("Menu item not found.");
    }
    this.activateItem(item);
  }

  private render(): void {
    const menu = this.el.menu;
    const shells = this.host.shells();
    const elevated = this.host.isElevated();
    menu.replaceChildren();

    if (elevated) {
      const note = document.createElement("div");
      note.className = "menu-elevated-note";
      note.append(iconSpan("icon icon-14", icons.shield));
      const text = document.createElement("span");
      text.textContent = "This window is elevated. New tabs open as administrator.";
      note.append(text);
      menu.append(note);
    }

    const addHeading = (label: string, kind: "plain" | "admin" | "standard" = "plain"): void => {
      const heading = document.createElement("div");
      heading.className = `menu-heading${kind === "plain" ? "" : ` is-${kind}`}`;
      if (kind === "admin") {
        heading.append(iconSpan("icon icon-12", icons.shield));
      } else if (kind === "standard") {
        heading.append(iconSpan("icon icon-12", icons.user));
      }
      const title = document.createElement("span");
      title.textContent = label;
      heading.append(title);
      if (kind !== "plain") {
        const hint = document.createElement("span");
        hint.className = "menu-heading-hint";
        hint.textContent = kind === "standard" ? "runas" : "New window";
        heading.append(hint);
      }
      menu.append(heading);
    };

    const addItem = (shell: ShellInfo, action: MenuLaunchMode): void => {
      const admin = action === "elevate";
      const item = document.createElement("button");
      item.type = "button";
      item.className = `menu-item${admin ? " is-admin" : ""}`;
      item.setAttribute("role", "menuitem");
      item.dataset.shellId = shell.id;
      item.dataset.wslDistro = shell.wslDistro ?? "";
      item.dataset.action = action;
      item.title =
        action === "elevate"
          ? `Open ${shell.label} as administrator in a new window`
          : action === "deelevate"
            ? `Open ${shell.label} in a new window without administrator rights (runas)`
            : `Open a new ${shell.label} tab`;

      item.append(iconSpan("menu-icon", admin ? icons.shield : shellKindIcon(shell.kind)));
      const text = document.createElement("span");
      text.className = "menu-item-text";
      const label = document.createElement("span");
      label.className = "menu-item-label";
      label.textContent = shell.label;
      const detail = document.createElement("span");
      detail.className = "menu-item-detail";
      detail.textContent = shell.detail;
      text.append(label, detail);
      item.append(text);
      menu.append(item);
    };

    addHeading("New tab");
    if (shells.length === 0) {
      const empty = document.createElement("div");
      empty.className = "menu-empty";
      empty.textContent = "No shells were found.";
      menu.append(empty);
    } else {
      for (const shell of shells) {
        addItem(shell, "new-tab");
      }
    }

    if (shells.length > 0) {
      const separator = document.createElement("div");
      separator.className = "menu-separator";
      separator.setAttribute("role", "separator");
      menu.append(separator);
      if (elevated) {
        addHeading("Run without admin rights", "standard");
        for (const shell of shells) {
          addItem(shell, "deelevate");
        }
      } else {
        addHeading("Run as administrator", "admin");
        for (const shell of shells) {
          addItem(shell, "elevate");
        }
      }
    }

    const footer = document.createElement("div");
    footer.className = "menu-footer";
    const version = document.createElement("span");
    version.textContent = `rterminal v${this.host.version()}`;
    const status = document.createElement("span");
    status.textContent = elevated ? "Administrator" : "No admin rights";
    footer.append(version, status);
    menu.append(footer);
  }

  private activateItem(item: HTMLButtonElement): void {
    const shellId = item.dataset.shellId;
    const action = item.dataset.action;
    if (!shellId || (action !== "new-tab" && action !== "elevate" && action !== "deelevate")) {
      return;
    }
    const wslDistro = item.dataset.wslDistro || null;
    const shell = this.host
      .shells()
      .find(
        (candidate) =>
          candidate.id === shellId && (candidate.wslDistro ?? null) === wslDistro,
      );
    if (!shell) {
      return;
    }
    this.close(false);
    this.host.onSelectShell(shell, action);
  }

  private readonly onClick = (event: MouseEvent): void => {
    const item = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>(
      ".menu-item",
    );
    if (item) {
      this.activateItem(item);
    }
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const count = this.itemEls.length;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
      return;
    }
    if (event.key === "Tab") {
      this.close(false);
      return;
    }
    if (count === 0) {
      return;
    }
    const current = this.itemEls.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (event.key === "ArrowDown") {
      next = (current + 1 + count) % count;
    } else if (event.key === "ArrowUp") {
      next = (current - 1 + count) % count;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = count - 1;
    }
    if (next >= 0) {
      event.preventDefault();
      event.stopPropagation();
      this.itemEls[next]?.focus({ preventScroll: true });
    }
  };

  private readonly onDocumentPointerDown = (event: PointerEvent): void => {
    if (!this.openState) {
      return;
    }
    const target = event.target as Node | null;
    if (!target) {
      return;
    }
    if (this.el.menu.contains(target) || this.el.button.contains(target)) {
      return;
    }
    this.close(false);
  };
}
