import type { Db } from "../database/db";
import { hmacHex, hmacSha256, randomToken, safeEqual, toHex } from "../utils/crypto";
import type { TelegramProfile } from "./users";

export const SESSION_TTL_MS = 30 * 24 * 3600_000;
export const LOGIN_LINK_TTL_MS = 10 * 60_000;
export const INIT_DATA_MAX_AGE_S = 24 * 3600;

export interface InitDataResult {
  user: TelegramProfile;
  authDate: number;
  queryId?: string;
}

/**
 * Verify Telegram Mini App initData per https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 * secret_key = HMAC_SHA256(key="WebAppData", msg=bot_token); hash = hex(HMAC_SHA256(secret_key, data_check_string)).
 * Never trust initDataUnsafe on the client.
 */
export async function verifyInitData(
  initData: string,
  botToken: string,
  nowS = Math.floor(Date.now() / 1000),
  maxAgeS = INIT_DATA_MAX_AGE_S,
): Promise<InitDataResult | null> {
  if (!initData || !botToken || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return null;
  params.delete("hash");
  const dataCheck = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const secret = await hmacSha256("WebAppData", botToken);
  const expected = toHex(await hmacSha256(new Uint8Array(secret), dataCheck));
  if (!safeEqual(expected, hash)) return null;
  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || authDate <= 0) return null;
  if (nowS - authDate > maxAgeS || authDate - nowS > 60) return null;
  try {
    const user = JSON.parse(params.get("user") ?? "null") as TelegramProfile | null;
    if (!user || !Number.isSafeInteger(user.id)) return null;
    return { user, authDate, queryId: params.get("query_id") ?? undefined };
  } catch {
    return null;
  }
}

const hashToken = (secret: string, token: string) => hmacHex(secret, token);

export async function createSession(
  db: Db,
  secret: string,
  userId: string,
  client: string,
  kind: "session" | "login_link" = "session",
): Promise<{ token: string; expiresAt: number }> {
  const token = randomToken(32);
  const now = Date.now();
  const expiresAt = now + (kind === "session" ? SESSION_TTL_MS : LOGIN_LINK_TTL_MS);
  await db.run(
    `INSERT INTO auth_sessions (id, user_id, kind, client, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    await hashToken(secret, token),
    userId,
    kind,
    client,
    expiresAt,
    now,
  );
  return { token, expiresAt };
}

export interface SessionInfo {
  sessionId: string;
  userId: string;
  telegramId: number;
  timezone: string;
  status: string;
}

export async function resolveSession(db: Db, secret: string, token: string): Promise<SessionInfo | "expired" | null> {
  if (!token || token.length > 200) return null;
  const id = await hashToken(secret, token);
  const row = await db.first<{
    id: string;
    user_id: string;
    expires_at: number;
    last_used_at: number | null;
    telegram_id: number;
    status: string;
    timezone: string | null;
  }>(
    `SELECT a.id, a.user_id, a.expires_at, a.last_used_at, u.telegram_id, u.status, s.timezone
     FROM auth_sessions a JOIN users u ON u.id = a.user_id LEFT JOIN user_settings s ON s.user_id = u.id
     WHERE a.id = ? AND a.kind = 'session'`,
    id,
  );
  if (!row) return null;
  const now = Date.now();
  if (row.expires_at <= now) {
    await db.run(`DELETE FROM auth_sessions WHERE id = ?`, id);
    return "expired";
  }
  // Touch at most every 10 minutes to save D1 writes
  if (!row.last_used_at || now - row.last_used_at > 600_000) {
    await db.run(`UPDATE auth_sessions SET last_used_at = ? WHERE id = ?`, now, id);
  }
  return {
    sessionId: id,
    userId: row.user_id,
    telegramId: row.telegram_id,
    timezone: row.timezone ?? "Asia/Ho_Chi_Minh",
    status: row.status,
  };
}

/** One-time login link (sent by the bot via /login) → exchanged once for a web session. */
export async function consumeLoginLink(db: Db, secret: string, token: string): Promise<string | null> {
  if (!token || token.length > 200) return null;
  const id = await hashToken(secret, token);
  const row = await db.first<{ user_id: string }>(
    `DELETE FROM auth_sessions WHERE id = ? AND kind = 'login_link' AND expires_at > ? RETURNING user_id`,
    id,
    Date.now(),
  );
  return row?.user_id ?? null;
}

export async function revokeSession(db: Db, sessionId: string): Promise<void> {
  await db.run(`DELETE FROM auth_sessions WHERE id = ?`, sessionId);
}

export async function revokeAllSessions(db: Db, userId: string): Promise<number> {
  return db.run(`DELETE FROM auth_sessions WHERE user_id = ?`, userId);
}
