import { icons } from "./icons";

/** Inline icon markup for template strings. */
export function iconHtml(className: string, svg: string): string {
  return `<span class="${className}" aria-hidden="true">${svg}</span>`;
}

/** Inline icon element for DOM construction. */
export function iconSpan(className: string, svg: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = svg;
  return span;
}

/** Icon for a shell kind reported by the Rust catalog. */
export function shellKindIcon(kind: string): string {
  if (kind === "cmd") {
    return icons.cmd;
  }
  if (kind === "wsl") {
    return icons.wsl;
  }
  return icons.powershell;
}

/** Strip control characters before showing process text in notices or toasts. */
export function controlText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, " ");
}
