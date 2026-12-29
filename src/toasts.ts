import { icons } from "./icons";
import { iconSpan } from "./ui";

export type ToastKind = "error" | "info" | "success";

const MAX_TOASTS = 3;
const ERROR_TIMEOUT_MS = 6500;
const NOTICE_TIMEOUT_MS = 4200;

/** Stacked, self-dismissing toast notifications in one container. */
export class ToastStack {
  private readonly timers = new Map<HTMLElement, number>();

  constructor(private readonly container: HTMLElement) {}

  show(message: string, kind: ToastKind = "error"): void {
    while (this.container.children.length >= MAX_TOASTS) {
      const first = this.container.firstElementChild as HTMLElement | null;
      if (!first) {
        break;
      }
      this.remove(first);
    }

    const toast = document.createElement("div");
    toast.className = `toast toast-${kind}`;
    toast.setAttribute("role", kind === "error" ? "alert" : "status");
    const icon = kind === "error" ? icons.alert : kind === "success" ? icons.check : icons.info;
    toast.append(iconSpan("toast-icon", icon));

    const text = document.createElement("span");
    text.className = "toast-text";
    text.textContent = message;
    toast.append(text);

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "toast-dismiss";
    dismiss.setAttribute("aria-label", "Dismiss notification");
    dismiss.title = "Dismiss";
    dismiss.innerHTML = icons.closeSmall;
    dismiss.addEventListener("click", () => this.remove(toast));
    toast.append(dismiss);

    this.container.append(toast);
    const timeout = kind === "error" ? ERROR_TIMEOUT_MS : NOTICE_TIMEOUT_MS;
    this.timers.set(
      toast,
      window.setTimeout(() => this.remove(toast), timeout),
    );
  }

  /** Visible toast texts, oldest first. */
  texts(): string[] {
    return Array.from(this.container.querySelectorAll<HTMLElement>(".toast-text")).map(
      (node) => node.textContent ?? "",
    );
  }

  /** Clear pending timers without touching the DOM (used during window teardown). */
  destroy(): void {
    for (const timer of this.timers.values()) {
      window.clearTimeout(timer);
    }
    this.timers.clear();
  }

  private remove(toast: HTMLElement): void {
    const timer = this.timers.get(toast);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.timers.delete(toast);
    }
    toast.remove();
  }
}
