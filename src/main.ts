import "./styles.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "./api";
import { App } from "./app";
import { bootApp } from "./boot";

async function preloadFonts(): Promise<void> {
  if (!("fonts" in document)) {
    return;
  }
  try {
    await Promise.all([
      document.fonts.load('450 14px "JetBrains Mono"'),
      document.fonts.load('700 14px "JetBrains Mono"'),
      document.fonts.load('italic 450 14px "JetBrains Mono"'),
    ]);
    await document.fonts.ready;
  } catch (error) {
    console.warn("Font preload did not finish; using fallback fonts.", error);
  }
}

function renderFatalError(root: HTMLElement, message: string): void {
  root.replaceChildren();
  const screen = document.createElement("div");
  screen.className = "fatal-screen";
  const mark = document.createElement("div");
  mark.className = "fatal-mark";
  mark.textContent = ">_";
  const title = document.createElement("div");
  title.className = "fatal-title";
  title.textContent = "rterminal could not start";
  const detail = document.createElement("div");
  detail.className = "fatal-detail";
  detail.textContent = message;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "fatal-close";
  close.textContent = "Close";
  close.addEventListener("click", () => {
    void getCurrentWindow().close().catch(() => undefined);
  });
  screen.append(mark, title, detail, close);
  root.append(screen);
}

async function boot(): Promise<void> {
  const root = document.querySelector<HTMLDivElement>("#app");
  if (!root) {
    return;
  }
  const win = getCurrentWindow();
  await preloadFonts();
  await bootApp({
    initApp: () => new App(root).init(),
    showWindow: async () => {
      await win.show();
    },
    focusWindow: async () => {
      await win.setFocus();
    },
    renderFatal: (message) => renderFatalError(root, message),
    signalReady: () => api.launchReady(),
    signalFailed: () => api.launchFailed(),
    logError: (message, error) => console.error(message, error),
  });
}

void boot();
