import type { Db } from "../database/db";
import type { Env } from "../env";
import { AppError } from "../utils/errors";
import type { Logger } from "../utils/logger";
import { notifyOnce, type Sender } from "./notifications";
import { sendTelegramMessage } from "./telegramApi";

/**
 * Tell the owner when something failed on its own (the hourly run, a request that crashed), instead of
 * it only sitting in the logs. At most one message per kind of failure per hour, and never any detail
 * that could leak data: only what was being done and an error code.
 */
export async function alertError(
  db: Db,
  env: Env,
  log: Logger,
  target: { userId: string; telegramId: number },
  what: string,
  err: unknown,
  send: Sender = sendTelegramMessage,
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const code = err instanceof AppError ? err.code : err instanceof Error ? err.name : "UNKNOWN";
  const hour = Math.floor(Date.now() / 3_600_000);
  try {
    await notifyOnce(
      db,
      env,
      log,
      {
        ...target,
        kind: "error",
        title: "⚠️ Bot vừa gặp lỗi",
        body: `Khi ${what} (mã ${code}). Mình sẽ tự thử lại ở lần chạy sau. Nếu tin này lặp lại nhiều lần, hãy báo cho người cài đặt bot.`,
        dedupeKey: `error:${what}:${hour}`,
      },
      send,
    );
  } catch {
    // the alert itself must never turn one failure into two
  }
}
