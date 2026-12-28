import type { ShellInfo, ShellLaunch } from "./api";
import { icons } from "./icons";
import { findShell, titleForShell } from "./shell-meta";
import { iconSpan } from "./ui";

/**
 * Render the title-bar admin slot. Elevated windows show a badge; standard-user
 * windows show the Admin button that opens a new elevated window for the active shell.
 */
export function renderAdminSlot(
  container: HTMLElement,
  elevated: boolean,
  shells: readonly ShellInfo[],
  launch: ShellLaunch | null,
): void {
  container.replaceChildren();
  if (elevated) {
    const badge = document.createElement("span");
    badge.className = "admin-badge";
    badge.title = "This window runs with administrator rights. Every tab is elevated.";
    badge.append(iconSpan("icon icon-13", icons.shield));
    const label = document.createElement("span");
    label.textContent = "Administrator";
    badge.append(label);
    container.append(badge);
    return;
  }

  const button = document.createElement("button");
  button.id = "admin-btn";
  button.type = "button";
  button.className = "admin-btn";
  const shell = launch ? findShell(shells, launch) : undefined;
  const shellTitle = shell ? titleForShell(shell) : "the selected shell";
  button.title = `Open a new elevated window with ${shellTitle} (UAC prompt)`;
  button.setAttribute("aria-label", `Open a new administrator window with ${shellTitle}`);
  button.append(iconSpan("icon icon-13", icons.shield));
  const label = document.createElement("span");
  label.textContent = "Admin";
  button.append(label);
  container.append(button);
}
