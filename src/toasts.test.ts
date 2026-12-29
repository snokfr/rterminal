import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastStack } from "./toasts";

function setup() {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  return { container, toasts: new ToastStack(container) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ToastStack", () => {
  it("shows error, info, and success toasts with roles and dismiss buttons", () => {
    const h = setup();
    h.toasts.show("Could not start");
    h.toasts.show("Waiting for UAC", "info");
    h.toasts.show("Opened a window", "success");

    const toasts = h.container.querySelectorAll<HTMLElement>(".toast");
    expect(toasts).toHaveLength(3);
    expect(toasts[0].classList.contains("toast-error")).toBe(true);
    expect(toasts[0].getAttribute("role")).toBe("alert");
    expect(toasts[1].classList.contains("toast-info")).toBe(true);
    expect(toasts[1].getAttribute("role")).toBe("status");
    expect(toasts[2].classList.contains("toast-success")).toBe(true);
    expect(toasts[2].getAttribute("role")).toBe("status");
    expect(toasts[0].querySelector(".toast-icon svg")).not.toBeNull();
    expect(toasts[0].querySelector(".toast-dismiss")?.getAttribute("aria-label")).toBe(
      "Dismiss notification",
    );
    expect(h.toasts.texts()).toEqual(["Could not start", "Waiting for UAC", "Opened a window"]);
  });

  it("keeps at most three toasts and drops the oldest", () => {
    const h = setup();
    h.toasts.show("one");
    h.toasts.show("two");
    h.toasts.show("three");
    h.toasts.show("four");

    expect(h.toasts.texts()).toEqual(["two", "three", "four"]);
  });

  it("removes a toast when its dismiss button is clicked", () => {
    const h = setup();
    h.toasts.show("one");
    h.toasts.show("two");

    h.container.querySelector<HTMLButtonElement>(".toast-dismiss")!.click();

    expect(h.toasts.texts()).toEqual(["two"]);
  });

  it("auto-dismisses errors after 6.5 seconds and notices after 4.2 seconds", () => {
    vi.useFakeTimers();
    const h = setup();
    h.toasts.show("error");
    h.toasts.show("notice", "info");

    vi.advanceTimersByTime(4199);
    expect(h.toasts.texts()).toEqual(["error", "notice"]);
    vi.advanceTimersByTime(1);
    expect(h.toasts.texts()).toEqual(["error"]);
    vi.advanceTimersByTime(2299);
    expect(h.toasts.texts()).toEqual(["error"]);
    vi.advanceTimersByTime(1);
    expect(h.toasts.texts()).toEqual([]);
  });

  it("clears pending timers on destroy", () => {
    vi.useFakeTimers();
    const h = setup();
    h.toasts.show("left over");
    h.toasts.destroy();
    vi.advanceTimersByTime(10000);

    // destroy() only clears timers; the DOM is removed when the window unloads.
    expect(h.toasts.texts()).toEqual(["left over"]);
  });
});
