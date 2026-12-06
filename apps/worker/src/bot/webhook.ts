import type { Update } from "grammy/types";
import type { BotInfo as UserFromGetMe } from "./types";
import { Db } from "../database/db";
import type { Env } from "../env";
import { safeEqual } from "../utils/crypto";
import { AppError, mapDbError } from "../utils/errors";
import { createLogger, errorFields } from "../utils/logger";
import { createBot, replyError } from "./bot";

// A pure cache of getMe (public bot identity); safe to lose between requests.
let cachedBotInfo: UserFromGetMe | null = null;

async function botInfo(env: Env, fetchFn: typeof fetch): Promise<UserFromGetMe> {
  if (cachedBotInfo) return cachedBotInfo;
  const res = await fetchFn(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`, {
    signal: AbortSignal.timeout(8000),
  });
  const json = (await res.json()) as { ok: boolean; result?: UserFromGetMe };
  if (!json.ok || !json.result) throw new AppError("UPSTREAM_UNAVAILABLE");
  cachedBotInfo = json.result;
  return cachedBotInfo;
}

/** A claim older than this is considered crashed and may be re-processed. */
const STALE_CLAIM_MS = 60_000;

export type ClaimResult = "claimed" | "done" | "busy";

export async function claimUpdate(db: Db, updateId: number, now = Date.now()): Promise<ClaimResult> {
  const claimed = await db.run(
    `INSERT INTO processed_updates (update_id, status, created_at) VALUES (?1, 'processing', ?2)
     ON CONFLICT (update_id) DO UPDATE SET created_at = ?2 WHERE processed_updates.status = 'processing' AND processed_updates.created_at < ?3`,
    updateId,
    now,
    now - STALE_CLAIM_MS,
  );
  if (claimed) return "claimed";
  const row = await db.first<{ status: string }>(`SELECT status FROM processed_updates WHERE update_id = ?`, updateId);
  return row?.status === "done" ? "done" : "busy";
}

export interface WebhookDeps {
  fetchFn?: typeof fetch;
  botInfo?: UserFromGetMe;
}

export async function handleTelegramWebhook(
  request: Request,
  env: Env,
  requestId: string,
  deps: WebhookDeps = {},
): Promise<Response> {
  const log = createLogger(env.LOG_LEVEL, { requestId });
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) return new Response("not configured", { status: 503 });
  const secret = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!safeEqual(secret, env.TELEGRAM_WEBHOOK_SECRET)) return new Response("unauthorized", { status: 401 });

  let update: Update;
  try {
    update = (await request.json()) as Update;
  } catch {
    return new Response("bad request", { status: 400 });
  }
  if (!Number.isSafeInteger(update?.update_id)) return new Response("bad request", { status: 400 });

  const db = new Db(env.DB);
  const claim = await claimUpdate(db, update.update_id);
  if (claim === "done") return new Response("ok");
  if (claim === "busy") return new Response("busy", { status: 409 }); // Telegram will retry later

  try {
    const info = deps.botInfo ?? (await botInfo(env, deps.fetchFn ?? fetch));
    const bot = createBot(env, { botInfo: info, fetchFn: deps.fetchFn }, requestId);
    try {
      await bot.handleUpdate(update);
    } catch (e) {
      const cause = (e as { error?: unknown }).error ?? e;
      const known = cause instanceof AppError ? cause : mapDbError(cause);
      // Transient database failures: release the claim so Telegram redelivers (ledger writes are idempotent).
      if (known?.code === "DATABASE_UNAVAILABLE") throw cause;
      log.error("bot handler failed", errorFields(cause));
      const ctx = (e as { ctx?: Parameters<typeof replyError>[0] }).ctx;
      if (ctx)
        await replyError(ctx, known ?? cause).catch((x) => log.warn("could not send error reply", errorFields(x)));
    }
    await db.run(`UPDATE processed_updates SET status = 'done' WHERE update_id = ?`, update.update_id);
    return new Response("ok");
  } catch (e) {
    log.error("webhook failed", errorFields(e));
    await db
      .run(`DELETE FROM processed_updates WHERE update_id = ? AND status = 'processing'`, update.update_id)
      .catch(() => {});
    return new Response("retry later", { status: 500 });
  }
}
