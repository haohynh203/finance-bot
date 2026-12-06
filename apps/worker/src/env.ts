export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  APP_NAME?: string;
  APP_ENV?: string;
  APP_TIMEZONE?: string;
  APP_CURRENCY?: string;
  APP_URL?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_ALLOWED_USER_IDS?: string;
  TELEGRAM_ALLOWED_GROUP_ID?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  AI_ENABLED?: string;
  AI_MAX_REQUESTS_PER_DAY?: string;
  SESSION_SECRET?: string;
  LOG_LEVEL?: string;
}

export interface AuthUser {
  id: string;
  telegramId: number;
  timezone: string;
}

export interface AppVariables {
  requestId: string;
  user: AuthUser;
  sessionId: string;
  authVia: "cookie" | "bearer";
}

export type AppEnv = { Bindings: Env; Variables: AppVariables };

export function allowedTelegramIds(env: Env): Set<number> {
  return new Set(
    (env.TELEGRAM_ALLOWED_USER_IDS ?? "")
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isSafeInteger(n) && n > 0),
  );
}

/** Personal mode: when an allowlist is configured only those Telegram users may use the app. */
export function isTelegramUserAllowed(env: Env, telegramId: number): boolean {
  const list = allowedTelegramIds(env);
  if (list.size === 0) return env.APP_ENV !== "production";
  return list.has(telegramId);
}

/** The single group chat (negative id) the bot may work in, if configured. */
export function allowedGroupId(env: Env): number | null {
  const n = Number((env.TELEGRAM_ALLOWED_GROUP_ID ?? "").trim());
  return Number.isSafeInteger(n) && n < 0 ? n : null;
}

/**
 * Where reports and reminders go. The group is used only when exactly one user is allowlisted,
 * so one person's finances are never posted where another app user can read them.
 */
export function notificationChatId(env: Env, telegramId: number): number {
  const group = allowedGroupId(env);
  return group !== null && allowedTelegramIds(env).size === 1 ? group : telegramId;
}

export const isProd = (env: Env) => env.APP_ENV === "production";
