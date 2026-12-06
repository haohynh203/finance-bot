import { alertError } from "../services/alerts";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { ZodError } from "zod";
import { Db } from "../database/db";
import { isProd, isTelegramUserAllowed, type AppEnv } from "../env";
import { resolveSession } from "../services/auth";
import { newId, sha256Hex } from "../utils/crypto";
import { AppError, mapDbError } from "../utils/errors";
import { createLogger, errorFields } from "../utils/logger";

export const SESSION_COOKIE = "hf_session";

export const requestId: MiddlewareHandler<AppEnv> = async (c, next) => {
  const id = newId();
  c.set("requestId", id);
  const started = Date.now();
  await next();
  c.res.headers.set("x-request-id", id);
  createLogger(c.env.LOG_LEVEL).info("request", {
    requestId: id,
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    ms: Date.now() - started,
  });
};

export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set("x-content-type-options", "nosniff");
  h.set("referrer-policy", "no-referrer");
  h.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  h.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  h.set("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
  h.set("cache-control", "no-store");
};

export const ok = (c: Context<AppEnv>, data: unknown, status: 200 | 201 = 200) =>
  c.json({ success: true, data, requestId: c.get("requestId") }, status);

export function errorResponse(err: unknown, c: Context<AppEnv>) {
  const log = createLogger(c.env.LOG_LEVEL, { requestId: c.get("requestId") });
  let appErr: AppError;
  if (err instanceof AppError) appErr = err;
  else if (err instanceof ZodError)
    appErr = new AppError(
      "VALIDATION_ERROR",
      err.issues[0]?.message,
      err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  else if (err instanceof SyntaxError) appErr = new AppError("VALIDATION_ERROR", "JSON không hợp lệ.");
  else appErr = mapDbError(err) ?? new AppError("INTERNAL_ERROR");
  if (appErr.status >= 500) log.error("request failed", { code: appErr.code, ...errorFields(err) });
  // a crash (not "Telegram/AI is down", which an alert through Telegram cannot help with)
  const user = c.get("user");
  if (appErr.status === 500 && user) {
    const task = alertError(
      new Db(c.env.DB),
      c.env,
      log,
      { userId: user.id, telegramId: user.telegramId },
      "xử lý yêu cầu từ Web/iPhone",
      appErr,
    );
    try {
      c.executionCtx.waitUntil(task);
    } catch {
      void task; // no execution context (tests): it still runs
    }
  }
  return c.json(
    {
      success: false,
      error: { code: appErr.code, message: appErr.message, details: appErr.details },
      requestId: c.get("requestId"),
    },
    appErr.status,
  );
}

/** Same-origin check for state-changing requests (CSRF defence in depth, together with SameSite=Strict). */
export const csrfProtection: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    if (origin) {
      const allowed = new Set([new URL(c.req.url).origin]);
      if (c.env.APP_URL) allowed.add(new URL(c.env.APP_URL).origin);
      if (!isProd(c.env)) allowed.add("http://localhost:5173");
      if (!allowed.has(origin)) throw new AppError("FORBIDDEN", "Nguồn yêu cầu không hợp lệ.");
    }
    const type = c.req.header("content-type");
    if (type && !type.includes("application/json"))
      throw new AppError("VALIDATION_ERROR", "Yêu cầu phải là application/json.");
  }
  await next();
};

/** Fixed-window limiter stored in D1 (Workers have no shared memory). */
export async function hitRateLimit(db: Db, key: string, limit: number, windowMs: number): Promise<boolean> {
  const now = Date.now();
  const r = await db.first<{ count: number }>(
    `INSERT INTO rate_limits (key, count, window_end) VALUES (?1, 1, ?2)
     ON CONFLICT (key) DO UPDATE SET count = CASE WHEN window_end <= ?3 THEN 1 ELSE count + 1 END,
       window_end = CASE WHEN window_end <= ?3 THEN ?2 ELSE window_end END
     RETURNING count`,
    key,
    now + windowMs,
    now,
  );
  return (r?.count ?? 0) > limit;
}

/**
 * Reads are not counted in D1 (a D1 write per GET would exhaust the free-tier write quota);
 * mutations are limited per user, and auth endpoints per client IP.
 */
export function rateLimit(
  scope: string,
  limit: number,
  windowMs = 60_000,
  mutationsOnly = false,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!mutationsOnly || !["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
      const who = c.get("user")?.id ?? c.req.header("cf-connecting-ip") ?? "local";
      if (await hitRateLimit(new Db(c.env.DB), `${scope}:${who}`, limit, windowMs)) throw new AppError("RATE_LIMITED");
    }
    await next();
  };
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.env.SESSION_SECRET || c.env.SESSION_SECRET.length < 32) throw new AppError("INTERNAL_ERROR");
  const header = c.req.header("authorization");
  const bearer = header?.startsWith("Bearer ") ? header.slice(7) : null;
  const token = bearer ?? getCookie(c, SESSION_COOKIE) ?? null;
  if (!token) throw new AppError("UNAUTHORIZED");
  const s = await resolveSession(new Db(c.env.DB), c.env.SESSION_SECRET, token);
  if (s === "expired") throw new AppError("SESSION_EXPIRED");
  if (!s) throw new AppError("UNAUTHORIZED");
  // Allowlist is re-checked on every request so removing a user takes effect immediately.
  if (s.status !== "active" || !isTelegramUserAllowed(c.env, s.telegramId)) throw new AppError("FORBIDDEN");
  c.set("user", { id: s.userId, telegramId: s.telegramId, timezone: s.timezone });
  c.set("sessionId", s.sessionId);
  c.set("authVia", bearer ? "bearer" : "cookie");
  await next();
};

/** Optional Idempotency-Key support for POSTs: same key + same body replays the stored response. */
export const idempotency: MiddlewareHandler<AppEnv> = async (c, next) => {
  const key = c.req.header("idempotency-key");
  if (c.req.method !== "POST" || !key) return next();
  if (!/^[\w-]{8,80}$/.test(key)) throw new AppError("VALIDATION_ERROR", "Idempotency-Key không hợp lệ.");
  const db = new Db(c.env.DB);
  const userId = c.get("user").id;
  const hash = await sha256Hex(`${c.req.path}\n${await c.req.raw.clone().text()}`);
  const claimed = await db.run(
    `INSERT INTO idempotency_keys (user_id, key, request_hash, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, key) DO NOTHING`,
    userId,
    key,
    hash,
    Date.now(),
  );
  if (!claimed) {
    const row = await db.first<{ request_hash: string; status_code: number | null; response: string | null }>(
      `SELECT request_hash, status_code, response FROM idempotency_keys WHERE user_id = ? AND key = ?`,
      userId,
      key,
    );
    if (row?.request_hash !== hash) throw new AppError("IDEMPOTENCY_MISMATCH");
    if (!row.response) throw new AppError("CONFLICT", "Yêu cầu đang được xử lý.");
    return new Response(row.response, {
      status: row.status_code ?? 200,
      headers: { "content-type": "application/json", "idempotent-replay": "true" },
    });
  }
  await next();
  if (c.res.status < 300) {
    await db.run(
      `UPDATE idempotency_keys SET status_code = ?, response = ? WHERE user_id = ? AND key = ?`,
      c.res.status,
      await c.res.clone().text(),
      userId,
      key,
    );
  } else {
    await db.run(`DELETE FROM idempotency_keys WHERE user_id = ? AND key = ?`, userId, key);
  }
};
