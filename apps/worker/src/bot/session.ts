import type { Db } from "../database/db";

/** Conversation state lives in D1 — Workers keep no reliable memory between requests. */
export type BotState =
  /** "Chi": one question, then it is saved like a typed message (the wallet and category are fixed by a tap). */
  | { flow: "tx"; type: "income" | "expense"; step: "amount" }
  | { flow: "transfer"; step: "from" | "to" | "amount"; walletId?: string; toWalletId?: string }
  | { flow: "search"; step: "query" };

export const SESSION_TTL = 20 * 60_000;

export async function getState(db: Db, chatId: number, userId: string): Promise<BotState | null> {
  const r = await db.first<{ state: string }>(
    `SELECT state FROM telegram_sessions WHERE chat_id = ? AND user_id = ? AND expires_at > ?`,
    chatId,
    userId,
    Date.now(),
  );
  return r ? (JSON.parse(r.state) as BotState) : null;
}

export async function setState(db: Db, chatId: number, userId: string, state: BotState): Promise<void> {
  const now = Date.now();
  await db.run(
    `INSERT INTO telegram_sessions (chat_id, user_id, state, expires_at, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (chat_id) DO UPDATE SET user_id = excluded.user_id, state = excluded.state, expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
    chatId,
    userId,
    JSON.stringify(state),
    now + SESSION_TTL,
    now,
  );
}

export async function clearState(db: Db, chatId: number): Promise<void> {
  await db.run(`DELETE FROM telegram_sessions WHERE chat_id = ?`, chatId);
}
