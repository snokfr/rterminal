import "./styles.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { App } from "./app";
import { errorMessage } from "./api";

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
  try {
    const app = new App(root);
    await app.init();
  } catch (error) {
    console.error("rterminal startup failed.", error);
    renderFatalError(root, errorMessage(error));
  } finally {
    try {
      await win.show();
      await win.setFocus();
    } catch (error) {
      console.error("Could not show the rterminal window.", error);
    }
  }
}

void boot();
