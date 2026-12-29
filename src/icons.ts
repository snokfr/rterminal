function stroke(paths: string, width = 1.5): string {
  return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
}

function solid(paths: string): string {
  return `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">${paths}</svg>`;
}

export const icons = {
  mark: `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="1" y="1" width="18" height="18" rx="5" fill="#0f1823" stroke="#294056" stroke-width="1"/><path d="M5.1 5.9 8.7 9.5 5.1 13.1" fill="none" stroke="#3ddcf7" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.4 13.3h4.3" fill="none" stroke="#a6f3ff" stroke-width="1.9" stroke-linecap="round"/></svg>`,

  plus: stroke(`<path d="M8 3.2v9.6M3.2 8h9.6"/>`),

  chevronDown: stroke(`<path d="m4.2 6.2 3.8 3.8 3.8-3.8"/>`),

  shield: stroke(
    `<path d="M8 1.8 12.8 3.6v3.9c0 2.9-1.95 5.3-4.8 6.3-2.85-1-4.8-3.4-4.8-6.3V3.6L8 1.8Z"/><path d="m5.8 7.9 1.55 1.55 2.95-3"/>`,
    1.45,
  ),

  user: stroke(
    `<circle cx="8" cy="5" r="2.5"/><path d="M3.3 13.2c.35-2.45 2.2-4 4.7-4s4.35 1.55 4.7 4"/>`,
    1.4,
  ),

  closeSmall: stroke(`<path d="m4.3 4.3 7.4 7.4M11.7 4.3l-7.4 7.4"/>`, 1.4),

  minimize: stroke(`<path d="M3.2 8h9.6"/>`, 1.4),

  maximize: stroke(`<rect x="3.4" y="3.4" width="9.2" height="9.2" rx="1"/>`, 1.35),

  restore: stroke(
    `<rect x="5.2" y="5.2" width="7.6" height="7.6" rx="1"/><path d="M3.2 10.2V4.2c0-.55.45-1 1-1h6"/>`,
    1.35,
  ),

  close: stroke(`<path d="M4 4l8 8M12 4l-8 8"/>`, 1.35),

  search: stroke(`<circle cx="7.1" cy="7.1" r="4.2"/><path d="m10.3 10.3 3 3"/>`, 1.45),

  arrowUp: stroke(`<path d="M8 12.5v-9M4.5 7 8 3.5 11.5 7"/>`, 1.5),

  arrowDown: stroke(`<path d="M8 3.5v9M4.5 9 8 12.5 11.5 9"/>`, 1.5),

  powershell: stroke(`<path d="M3.2 4.3 6.9 8l-3.7 3.7M8.6 11.8h4.2"/>`, 1.55),

  cmd: stroke(
    `<rect x="2" y="2.8" width="12" height="10.4" rx="2"/><path d="m4.6 6.2 2.2 1.9-2.2 1.9M8.2 10.1h3.2"/>`,
    1.35,
  ),

  wsl: stroke(
    `<path d="M5.2 4.7c0-1.6 1.2-2.9 2.8-2.9s2.8 1.3 2.8 2.9v1.1c1 .9 1.7 2.3 1.7 3.9 0 2.7-2 4.9-4.5 4.9s-4.5-2.2-4.5-4.9c0-1.6.7-3 1.7-3.9V4.7Z"/><path d="M7 6.6h2L8 7.8 7 6.6Z" fill="currentColor" stroke="none"/>`,
    1.3,
  ) + solid(`<circle cx="6.8" cy="5" r=".65"/><circle cx="9.2" cy="5" r=".65"/>`),

  info: stroke(`<circle cx="8" cy="8" r="6.2"/><path d="M8 7.2v3.8"/>`) + solid(`<circle cx="8" cy="4.9" r=".75"/>`),

  alert: stroke(`<path d="M8 2.2 14 13H2L8 2.2Z"/><path d="M8 6.4v3.1"/>`) + solid(`<circle cx="8" cy="11.2" r=".75"/>`),

  check: stroke(`<circle cx="8" cy="8" r="6.2"/><path d="m5.2 8.2 1.9 1.9 3.7-4"/>`),
};
