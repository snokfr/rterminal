import type { ShellInfo, ShellLaunch } from "./api";
import { icons } from "./icons";
import { findShell, titleForShell } from "./shell-meta";
import { iconSpan } from "./ui";

/**
 * Render the title-bar admin slot. Elevated windows show the Administrator badge
 * and a No admin button (runas to a new window without administrator rights).
 * Non-admin windows show the Admin button that opens a new elevated window.
 */
export function renderAdminSlot(
  container: HTMLElement,
  elevated: boolean,
  shells: readonly ShellInfo[],
  launch: ShellLaunch | null,
): void {
  container.replaceChildren();
  const shell = launch ? findShell(shells, launch) : undefined;
  const shellTitle = shell ? titleForShell(shell) : "the selected shell";

  if (elevated) {
    const badge = document.createElement("span");
    badge.className = "admin-badge";
    badge.title = "This window runs with administrator rights. Every tab is elevated.";
    badge.append(iconSpan("icon icon-13", icons.shield));
    const label = document.createElement("span");
    label.textContent = "Administrator";
    badge.append(label);
    container.append(badge);

    const standard = document.createElement("button");
    standard.id = "standard-btn";
    standard.type = "button";
    standard.className = "admin-btn is-standard";
    standard.title = `Open a new window without administrator rights with ${shellTitle} (runas)`;
    standard.setAttribute(
      "aria-label",
      `Open a new window without administrator rights with ${shellTitle}`,
    );
    standard.append(iconSpan("icon icon-13", icons.user));
    const standardLabel = document.createElement("span");
    standardLabel.textContent = "No admin";
    standard.append(standardLabel);
    container.append(standard);
    return;
  }

  const button = document.createElement("button");
  button.id = "admin-btn";
  button.type = "button";
  button.className = "admin-btn";
  button.title = `Open a new elevated window with ${shellTitle} (UAC prompt)`;
  button.setAttribute("aria-label", `Open a new administrator window with ${shellTitle}`);
  button.append(iconSpan("icon icon-13", icons.shield));
  const label = document.createElement("span");
  label.textContent = "Admin";
  button.append(label);
  container.append(button);
}
