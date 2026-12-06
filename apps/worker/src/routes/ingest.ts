import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { Db } from "../database/db";
import { isTelegramUserAllowed, type AppEnv } from "../env";
import { csrfProtection, ok, rateLimit } from "../middleware/core";
import { handleNotification, resolveIngestToken } from "../services/ingest";
import { AppError } from "../utils/errors";
import { createLogger } from "../utils/logger";

/** Receives notifications forwarded by the owner's phone. Its own token, not a login session. */
export const ingestRoutes = new Hono<AppEnv>();

ingestRoutes.use(
  "*",
  bodyLimit({
    maxSize: 16 * 1024,
    onError: () => {
      throw new AppError("VALIDATION_ERROR", "Dữ liệu gửi lên quá lớn.");
    },
  }),
);
ingestRoutes.use("*", csrfProtection);
ingestRoutes.use("*", async (c, next) => {
  if (!c.env.SESSION_SECRET || c.env.SESSION_SECRET.length < 32) throw new AppError("INTERNAL_ERROR");
  const header = c.req.header("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const user = await resolveIngestToken(new Db(c.env.DB), c.env.SESSION_SECRET, token);
  // Same answer for an unknown, revoked or malformed token.
  if (!user) throw new AppError("UNAUTHORIZED");
  if (user.status !== "active" || !isTelegramUserAllowed(c.env, user.telegramId)) throw new AppError("FORBIDDEN");
  c.set("user", { id: user.id, telegramId: user.telegramId, timezone: user.timezone });
  await next();
});
ingestRoutes.use("*", rateLimit("ingest", 30));

const bodySchema = z.object({
  app: z.string().max(60).default(""),
  title: z.string().max(300).default(""),
  message: z.string().max(2000).default(""),
});

ingestRoutes.post("/notification", async (c) => {
  const input = bodySchema.parse(await c.req.json());
  const user = c.get("user");
  const status = await handleNotification(
    new Db(c.env.DB),
    c.env,
    createLogger(c.env.LOG_LEVEL, { requestId: c.get("requestId") }),
    { ...user, status: "active" },
    input,
  );
  return ok(c, { status });
});
