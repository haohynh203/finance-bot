/** Thin typed wrapper over the official Telegram WebApp script. initDataUnsafe is never used. */
interface TgButton {
  show(): void;
  hide(): void;
  onClick(cb: () => void): void;
  offClick(cb: () => void): void;
}
export interface TelegramWebApp {
  initData: string;
  colorScheme: "light" | "dark";
  themeParams: Record<string, string>;
  safeAreaInset?: { top: number; bottom: number };
  contentSafeAreaInset?: { top: number; bottom: number };
  ready(): void;
  expand(): void;
  onEvent(e: string, cb: () => void): void;
  offEvent(e: string, cb: () => void): void;
  BackButton: TgButton;
  MainButton: TgButton & { setText(t: string): void };
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

export const tg = (): TelegramWebApp | null => (window.Telegram?.WebApp?.initData ? window.Telegram.WebApp : null);

const THEME_KEYS = {
  "--bg": "secondary_bg_color",
  "--card": "bg_color",
  "--fg": "text_color",
  "--muted": "hint_color",
  "--primary": "button_color",
  "--primary-fg": "button_text_color",
} as const;

/** useTelegramColors=false removes the overrides so an explicit light/dark choice can take effect. */
export function applyTelegramTheme(app: TelegramWebApp, useTelegramColors: boolean) {
  const root = document.documentElement;
  for (const [css, key] of Object.entries(THEME_KEYS)) {
    const value = app.themeParams[key];
    if (useTelegramColors && value) root.style.setProperty(css, value);
    else root.style.removeProperty(css);
  }
  const top = (app.safeAreaInset?.top ?? 0) + (app.contentSafeAreaInset?.top ?? 0);
  root.style.setProperty("--safe-top", `${top}px`);
  root.style.setProperty("--safe-bottom", `${app.safeAreaInset?.bottom ?? 0}px`);
}
