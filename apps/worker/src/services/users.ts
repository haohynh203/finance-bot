import { DEFAULT_CATEGORIES } from "@finance/shared";
import type { Db } from "../database/db";
import { newId } from "../utils/crypto";

export interface TelegramProfile {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
  language_code?: string;
}

export interface UserRecord {
  id: string;
  telegram_id: number;
  status: string;
  timezone: string;
  first_name: string | null;
  username: string | null;
}

export async function findUserByTelegramId(db: Db, telegramId: number): Promise<UserRecord | null> {
  return db.first<UserRecord>(
    `SELECT u.id, u.telegram_id, u.status, u.first_name, u.username, COALESCE(s.timezone, 'Asia/Ho_Chi_Minh') AS timezone
     FROM users u LEFT JOIN user_settings s ON s.user_id = u.id WHERE u.telegram_id = ?`,
    telegramId,
  );
}

/**
 * Get or create the user for a verified Telegram identity. New users get settings, default
 * categories and a "Tiền mặt" wallet in one atomic batch (no production sample data).
 */
export async function ensureUser(db: Db, p: TelegramProfile, defaultTz: string): Promise<UserRecord> {
  const now = Date.now();
  const existing = await findUserByTelegramId(db, p.id);
  if (existing) {
    // Telegram sends the profile with every message; only write when it really changed.
    if ((existing.username ?? "") === (p.username ?? "") && (existing.first_name ?? "") === (p.first_name ?? ""))
      return existing;
    await db.run(
      `UPDATE users SET username = ?, first_name = ?, last_name = ?, language_code = ?, updated_at = ?
       WHERE id = ? AND (COALESCE(username,'') <> COALESCE(?, '') OR COALESCE(first_name,'') <> COALESCE(?, ''))`,
      p.username ?? null,
      p.first_name ?? null,
      p.last_name ?? null,
      p.language_code ?? null,
      now,
      existing.id,
      p.username ?? null,
      p.first_name ?? null,
    );
    return existing;
  }
  const userId = newId();
  const walletId = newId();
  const catIds = new Map(DEFAULT_CATEGORIES.map((c) => [c.key, newId()]));
  const stmts = [
    db.stmt(
      `INSERT INTO users (id, telegram_id, username, first_name, last_name, language_code, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (telegram_id) DO NOTHING`,
      userId,
      p.id,
      p.username ?? null,
      p.first_name ?? null,
      p.last_name ?? null,
      p.language_code ?? null,
      now,
      now,
    ),
    db.stmt(
      `INSERT INTO user_settings (user_id, timezone, default_wallet_id, updated_at)
             SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)`,
      userId,
      defaultTz,
      walletId,
      now,
      userId,
    ),
    db.stmt(
      `INSERT INTO wallets (id, user_id, name, type, icon, color, created_at, updated_at)
             SELECT ?, ?, 'Tiền mặt', 'cash', 'banknote', '#22c55e', ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)`,
      walletId,
      userId,
      now,
      now,
      userId,
    ),
    ...DEFAULT_CATEGORIES.map((c, i) =>
      db.stmt(
        `INSERT INTO categories (id, user_id, parent_id, key, name, kind, icon, color, sort_order, created_at, updated_at)
               SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)`,
        catIds.get(c.key)!,
        userId,
        c.parentKey ? (catIds.get(c.parentKey) ?? null) : null,
        c.key,
        c.name,
        c.kind,
        c.icon,
        c.color,
        i,
        now,
        now,
        userId,
      ),
    ),
  ];
  await db.batch(stmts);
  // A concurrent request may have won the race; read back whichever row exists.
  const created = await findUserByTelegramId(db, p.id);
  if (!created) throw new Error("user creation failed");
  return created;
}
