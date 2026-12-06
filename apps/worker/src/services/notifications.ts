import type { Db } from "../database/db";
import { notificationChatId, type Env } from "../env";
import { newId } from "../utils/crypto";
import { errorFields, type Logger } from "../utils/logger";
import { sendTelegramMessage, type InlineButton } from "./telegramApi";

export interface NotifyInput {
  userId: string;
  telegramId: number;
  kind: string;
  title: string;
  body: string;
  dedupeKey: string;
  buttons?: InlineButton[][];
}

export type Sender = typeof sendTelegramMessage;

/**
 * Exactly-once notification: the row with UNIQUE(user_id, dedupe_key) is claimed BEFORE sending,
 * so concurrent or repeated cron runs can't send the same event twice. A definite failure is
 * marked 'failed' and may be re-claimed by a later run.
 */
export async function notifyOnce(
  db: Db,
  env: Env,
  log: Logger,
  n: NotifyInput,
  send: Sender = sendTelegramMessage,
): Promise<boolean> {
  const id = newId();
  const claimed = await db.run(
    `INSERT INTO notifications (id, user_id, kind, title, body, dedupe_key, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
     ON CONFLICT (user_id, dedupe_key) DO UPDATE SET status = 'pending', error = NULL WHERE notifications.status = 'failed'`,
    id,
    n.userId,
    n.kind,
    n.title,
    n.body,
    n.dedupeKey,
    Date.now(),
  );
  if (!claimed) return false;
  try {
    await send(env, notificationChatId(env, n.telegramId), `${n.title}\n\n${n.body}`, n.buttons);
    await db.run(
      `UPDATE notifications SET status = 'sent' WHERE user_id = ? AND dedupe_key = ?`,
      n.userId,
      n.dedupeKey,
    );
    return true;
  } catch (e) {
    log.warn("notification send failed", { kind: n.kind, ...errorFields(e) });
    await db.run(
      `UPDATE notifications SET status = 'failed', error = ? WHERE user_id = ? AND dedupe_key = ?`,
      String((e as Error).message).slice(0, 200),
      n.userId,
      n.dedupeKey,
    );
    return false;
  }
}

export async function listNotifications(db: Db, userId: string, limit = 30) {
  const items = await db.all<{
    id: string;
    kind: string;
    title: string;
    body: string;
    status: string;
    readAt: number | null;
    createdAt: number;
  }>(
    `SELECT id, kind, title, body, status, read_at AS readAt, created_at AS createdAt FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`,
    userId,
    limit,
  );
  const unread = await db.first<{ n: number }>(
    `SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL`,
    userId,
  );
  return { items, unread: unread?.n ?? 0 };
}

export async function markAllRead(db: Db, userId: string) {
  return db.run(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL`, Date.now(), userId);
}
