import type { ShellInfo, ShellLaunch } from "./api";

/** Convert a catalog entry to the launch pair sent to Rust and stored as lastShell. */
export function launchForShell(shell: ShellInfo): ShellLaunch {
  return { shellId: shell.id, wslDistro: shell.wslDistro };
}

/** First tab shell: PowerShell when present, otherwise the first catalog entry. */
export function defaultLaunch(shells: readonly ShellInfo[]): ShellLaunch | null {
  const preferred = shells.find((shell) => shell.kind === "powershell") ?? shells[0];
  return preferred ? launchForShell(preferred) : null;
}

/**
 * Resolve a launch request against the Rust-provided catalog. There is no hardcoded
 * fallback catalog in the page: an unknown shell or an unlisted WSL distro is unavailable.
 */
export function findShell(
  shells: readonly ShellInfo[],
  launch: ShellLaunch,
): ShellInfo | undefined {
  if (launch.wslDistro) {
    const distro = launch.wslDistro;
    return shells.find((shell) => shell.kind === "wsl" && shell.wslDistro === distro);
  }
  return shells.find((shell) => shell.id === launch.shellId);
}

/** Tab title derived from catalog data. */
export function titleForShell(shell: ShellInfo): string {
  if (shell.kind === "wsl" && shell.wslDistro) {
    return `WSL · ${shell.wslDistro}`;
  }
  return shell.label;
}
