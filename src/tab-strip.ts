import { icons } from "./icons";
import { iconSpan, shellKindIcon } from "./ui";

export type TabVisualState = "starting" | "running" | "exited";

/** Minimal tab data needed to render the tab strip. */
export interface TabStripItem {
  id: string;
  title: string;
  state: TabVisualState;
  exitCode: number | null;
  shellKind: string;
  shellDetail: string;
  wslDistro: string | null;
}

export interface TabStripHost {
  onActivateTab(id: string): void;
  onCloseTab(id: string): void;
}

/** Renders and handles pointer input for the tab strip. */
export class TabStrip {
  constructor(
    private readonly container: HTMLElement,
    private readonly host: TabStripHost,
  ) {}

  bind(): void {
    this.container.addEventListener("click", this.onClick);
    this.container.addEventListener("auxclick", this.onAuxClick);
    this.container.addEventListener("wheel", this.onWheel, { passive: false });
  }

  destroy(): void {
    this.container.removeEventListener("click", this.onClick);
    this.container.removeEventListener("auxclick", this.onAuxClick);
    this.container.removeEventListener("wheel", this.onWheel);
  }

  render(
    tabs: readonly TabStripItem[],
    activeId: string | null,
    elevated: boolean,
  ): void {
    const fragment = document.createDocumentFragment();

    for (const tab of tabs) {
      const tabEl = document.createElement("div");
      tabEl.className = "tab";
      const active = tab.id === activeId;
      if (active) {
        tabEl.classList.add("is-active");
      }
      if (tab.state === "starting") {
        tabEl.classList.add("is-starting");
      } else if (tab.state === "exited") {
        tabEl.classList.add("is-exited");
      }
      tabEl.dataset.tabId = tab.id;
      tabEl.setAttribute("role", "tab");
      tabEl.setAttribute("aria-selected", active ? "true" : "false");
      tabEl.title = this.tooltipFor(tab, elevated);

      tabEl.append(iconSpan("tab-icon", shellKindIcon(tab.shellKind)));
      const title = document.createElement("span");
      title.className = "tab-title";
      title.textContent = tab.title;
      tabEl.append(title);

      if (tab.state === "starting") {
        const starting = document.createElement("span");
        starting.className = "tab-spinner";
        starting.title = "Starting shell";
        starting.setAttribute("aria-label", "Starting shell");
        tabEl.append(starting);
      } else if (tab.state === "exited") {
        const status = document.createElement("span");
        status.className = "tab-status";
        status.title =
          tab.exitCode === null
            ? "Process ended"
            : `Process exited with code ${tab.exitCode}`;
        tabEl.append(status);
      }

      if (elevated) {
        const admin = iconSpan("tab-admin", icons.shield);
        admin.title = "Elevated session";
        tabEl.append(admin);
      }

      const close = document.createElement("button");
      close.type = "button";
      close.className = "tab-close";
      close.setAttribute("aria-label", `Close ${tab.title} tab`);
      close.title = "Close tab (Ctrl+Shift+W)";
      close.innerHTML = icons.closeSmall;
      tabEl.append(close);

      fragment.append(tabEl);
    }

    this.container.replaceChildren(fragment);

    // Keep the active tab visible without moving the whole page.
    const activeEl = this.container.querySelector<HTMLElement>(".tab.is-active");
    if (activeEl) {
      const left = activeEl.offsetLeft;
      const right = left + activeEl.offsetWidth;
      if (left < this.container.scrollLeft) {
        this.container.scrollLeft = left;
      } else if (right > this.container.scrollLeft + this.container.clientWidth) {
        this.container.scrollLeft = right - this.container.clientWidth;
      }
    }
  }

  private tooltipFor(tab: TabStripItem, elevated: boolean): string {
    let tip = tab.title;
    if (tab.shellKind !== "wsl" || !tab.wslDistro) {
      tip += ` · ${tab.shellDetail}`;
    }
    if (elevated) {
      tip += " · Administrator";
    }
    if (tab.state === "starting") {
      tip += " · starting";
    } else if (tab.state === "exited") {
      tip +=
        tab.exitCode === null ? " · ended" : ` · exited with code ${tab.exitCode}`;
    }
    return tip;
  }

  private readonly onClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    const tabEl = target?.closest<HTMLElement>(".tab");
    const id = tabEl?.dataset.tabId;
    if (!id) {
      return;
    }
    if (target?.closest(".tab-close")) {
      event.stopPropagation();
      this.host.onCloseTab(id);
      return;
    }
    this.host.onActivateTab(id);
  };

  private readonly onAuxClick = (event: MouseEvent): void => {
    if (event.button !== 1) {
      return;
    }
    const tabEl = (event.target as HTMLElement | null)?.closest<HTMLElement>(".tab");
    const id = tabEl?.dataset.tabId;
    if (id) {
      event.preventDefault();
      this.host.onCloseTab(id);
    }
  };

  private readonly onWheel = (event: WheelEvent): void => {
    if (
      Math.abs(event.deltaY) > Math.abs(event.deltaX) &&
      this.container.scrollWidth > this.container.clientWidth
    ) {
      event.preventDefault();
      this.container.scrollLeft += event.deltaY;
    }
  };
}
