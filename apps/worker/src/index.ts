import { Hono } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import { handleTelegramWebhook } from "./bot/webhook";
import { runScheduled } from "./cron/scheduler";
import { Db } from "./database/db";
import { isProd, type AppEnv, type Env } from "./env";
import { errorResponse, ok, requestId, securityHeaders } from "./middleware/core";
import { api } from "./routes/api";
import { authRoutes } from "./routes/auth";
import { ingestRoutes } from "./routes/ingest";
import { AppError } from "./utils/errors";

export const app = new Hono<AppEnv>();

app.use("*", requestId, securityHeaders);
// Same-origin by default; cross-origin is only opened for the local Vite dev server.
app.use(
  "/api/*",
  cors({
    origin: (origin, c) => (!isProd(c.env) && origin === "http://localhost:5173" ? origin : null),
    credentials: true,
  }),
);
app.use(
  "/api/*",
  bodyLimit({
    maxSize: 3 * 1024 * 1024,
    onError: () => {
      throw new AppError("VALIDATION_ERROR", "Dữ liệu gửi lên quá lớn.");
    },
  }),
);

app.get("/api/v1/health", async (c) => {
  let database = "ok";
  try {
    await new Db(c.env.DB).first("SELECT 1 AS x FROM users LIMIT 1");
  } catch {
    database = "unavailable";
  }
  if (database !== "ok")
    return c.json(
      {
        success: false,
        error: { code: "DATABASE_UNAVAILABLE", message: "Cơ sở dữ liệu chưa sẵn sàng." },
        requestId: c.get("requestId"),
      },
      503,
    );
  return ok(c, { status: "ok", database, time: new Date().toISOString() });
});

app.route("/api/v1/auth", authRoutes);
app.route("/api/v1/ingest", ingestRoutes);
app.route("/api/v1", api);

app.post("/telegram/webhook", (c) => handleTelegramWebhook(c.req.raw, c.env, c.get("requestId")));

app.notFound((c) =>
  c.json(
    { success: false, error: { code: "NOT_FOUND", message: "Không tìm thấy." }, requestId: c.get("requestId") },
    404,
  ),
);
app.onError(errorResponse);

export default {
  fetch: app.fetch,
  scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduled(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
