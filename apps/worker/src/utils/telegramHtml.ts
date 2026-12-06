/** Telegram messages use parse_mode=HTML: every piece of dynamic text MUST go through esc(). */

export const HTML = { parse_mode: "HTML" } as const;

export const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const bold = (value: string) => `<b>${esc(value)}</b>`;
export const italic = (value: string) => `<i>${esc(value)}</i>`;

/** Ten-cell progress bar; anything above zero shows at least one cell. */
export function progressBar(percent: number): string {
  const filled = percent > 0 ? Math.min(10, Math.max(1, Math.round(percent / 10))) : 0;
  return "▰".repeat(filled) + "▱".repeat(10 - filled);
}

/** Plain "title + body" (notifications) → bold title, escaped body, within Telegram's length limit. */
export function formatNotice(text: string): string {
  const [title = "", ...rest] = text.slice(0, 3500).split("\n");
  return [bold(title), ...rest.map(esc)].join("\n");
}
