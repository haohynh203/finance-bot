import { Hono, type Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { Db } from "../database/db";
import { isProd, isTelegramUserAllowed, type AppEnv } from "../env";
import { csrfProtection, ok, rateLimit, requireAuth, SESSION_COOKIE } from "../middleware/core";
import {
  consumeLoginLink,
  createSession,
  revokeAllSessions,
  revokeSession,
  SESSION_TTL_MS,
  verifyInitData,
} from "../services/auth";
import { ensureUser } from "../services/users";
import { AppError } from "../utils/errors";

export const authRoutes = new Hono<AppEnv>();
authRoutes.use("*", csrfProtection);

function secrets(c: Context<AppEnv>) {
  if (!c.env.SESSION_SECRET || c.env.SESSION_SECRET.length < 32) throw new AppError("INTERNAL_ERROR");
  return c.env.SESSION_SECRET;
}

function setSessionCookie(c: Context<AppEnv>, token: string) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isProd(c.env) || c.req.url.startsWith("https:"),
    sameSite: "Strict",
    path: "/api",
    maxAge: SESSION_TTL_MS / 1000,
  });
}

/**
 * Mini App login. Returns a bearer token (kept in memory only) because Telegram's embedded
 * webviews do not reliably keep cookies; the cookie is set as well.
 */
authRoutes.post("/telegram", rateLimit("auth", 20), async (c) => {
  const secret = secrets(c);
  const { initData } = z.object({ initData: z.string().min(1).max(4096) }).parse(await c.req.json());
  const verified = await verifyInitData(initData, c.env.TELEGRAM_BOT_TOKEN ?? "");
  if (!verified) throw new AppError("UNAUTHORIZED", "Xác thực Telegram không hợp lệ hoặc đã hết hạn.");
  if (!isTelegramUserAllowed(c.env, verified.user.id))
    throw new AppError("FORBIDDEN", "Tài khoản Telegram này chưa được cấp quyền.");
  const db = new Db(c.env.DB);
  const user = await ensureUser(db, verified.user, c.env.APP_TIMEZONE ?? "Asia/Ho_Chi_Minh");
  if (user.status !== "active") throw new AppError("FORBIDDEN");
  const session = await createSession(db, secret, user.id, "miniapp");
  setSessionCookie(c, session.token);
  return ok(c, { token: session.token, expiresAt: session.expiresAt });
});

/** Web login: exchange the one-time link token (issued by the bot) for an HttpOnly cookie session. */
authRoutes.post("/link", rateLimit("auth", 20), async (c) => {
  const secret = secrets(c);
  const { token } = z.object({ token: z.string().min(10).max(200) }).parse(await c.req.json());
  const db = new Db(c.env.DB);
  const userId = await consumeLoginLink(db, secret, token);
  if (!userId)
    throw new AppError(
      "UNAUTHORIZED",
      "Liên kết đăng nhập không hợp lệ hoặc đã hết hạn. Gửi /login cho bot để lấy liên kết mới.",
    );
  const u = await db.first<{ telegram_id: number }>(`SELECT telegram_id FROM users WHERE id = ?`, userId);
  if (!u || !isTelegramUserAllowed(c.env, u.telegram_id)) throw new AppError("FORBIDDEN");
  const session = await createSession(db, secret, userId, "web");
  setSessionCookie(c, session.token);
  return ok(c, { expiresAt: session.expiresAt });
});

authRoutes.get("/me", requireAuth, async (c) => {
  const u = await new Db(c.env.DB).first(
    `SELECT first_name AS firstName, last_name AS lastName, username FROM users WHERE id = ?`,
    c.get("user").id,
  );
  return ok(c, { ...(u as object), timezone: c.get("user").timezone });
});

authRoutes.post("/logout", requireAuth, async (c) => {
  await revokeSession(new Db(c.env.DB), c.get("sessionId"));
  deleteCookie(c, SESSION_COOKIE, { path: "/api" });
  return ok(c, { loggedOut: true });
});

authRoutes.post("/logout-all", requireAuth, async (c) => {
  const revoked = await revokeAllSessions(new Db(c.env.DB), c.get("user").id);
  deleteCookie(c, SESSION_COOKIE, { path: "/api" });
  return ok(c, { revoked });
});
