import { parsePartial, walletCreateSchema, walletUpdateSchema } from "@finance/shared";
import type { z } from "zod";
import { b2i, bool, type Db, type Param } from "../database/db";
import { AppError, mapDbError, notFound } from "../utils/errors";
import { newId } from "../utils/crypto";
import { auditStmt, type AuditCtx } from "./audit";
import { createTransaction } from "./ledger";

interface WalletRow {
  id: string;
  name: string;
  type: string;
  icon: string;
  color: string;
  currency: string;
  initial_balance: number;
  balance: number;
  note: string | null;
  include_in_total: number;
  allow_negative: number;
  archived: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
  is_default?: number;
}

export function walletDto(r: WalletRow) {
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    icon: r.icon,
    color: r.color,
    currency: r.currency,
    initialBalance: r.initial_balance,
    balance: r.balance,
    note: r.note,
    includeInTotal: bool(r.include_in_total),
    allowNegative: bool(r.allow_negative),
    archived: bool(r.archived),
    isDefault: bool(r.is_default),
    sortOrder: r.sort_order,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
export type WalletDto = ReturnType<typeof walletDto>;

const SELECT = `SELECT w.*, (s.default_wallet_id = w.id) AS is_default FROM wallets w LEFT JOIN user_settings s ON s.user_id = w.user_id`;

export async function listWallets(db: Db, userId: string, includeArchived = false): Promise<WalletDto[]> {
  const rows = await db.all<WalletRow>(
    `${SELECT} WHERE w.user_id = ? ${includeArchived ? "" : "AND w.archived = 0"} ORDER BY w.archived, w.sort_order, w.created_at`,
    userId,
  );
  return rows.map(walletDto);
}

export async function getWallet(db: Db, userId: string, id: string): Promise<WalletDto> {
  const row = await db.first<WalletRow>(`${SELECT} WHERE w.id = ? AND w.user_id = ?`, id, userId);
  if (!row) throw notFound("Không tìm thấy ví.");
  return walletDto(row);
}

export async function createWallet(db: Db, ctx: AuditCtx, raw: z.input<typeof walletCreateSchema>): Promise<WalletDto> {
  const input = walletCreateSchema.parse(raw);
  const id = newId();
  const now = Date.now();
  const stmts = [
    db.stmt(
      `INSERT INTO wallets (id, user_id, name, type, icon, color, currency, initial_balance, balance, note, include_in_total, allow_negative, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM wallets WHERE user_id = ?), ?, ?)`,
      id,
      ctx.userId,
      input.name,
      input.type,
      input.icon,
      input.color,
      input.currency,
      input.initialBalance,
      input.initialBalance,
      input.note ?? null,
      b2i(input.includeInTotal),
      b2i(input.allowNegative),
      ctx.userId,
      now,
      now,
    ),
    auditStmt(db, ctx, "create", "wallet", id, undefined, input),
  ];
  if (input.isDefault)
    stmts.push(
      db.stmt(`UPDATE user_settings SET default_wallet_id = ?, updated_at = ? WHERE user_id = ?`, id, now, ctx.userId),
    );
  try {
    await db.batch(stmts);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return getWallet(db, ctx.userId, id);
}

export async function updateWallet(
  db: Db,
  ctx: AuditCtx,
  id: string,
  raw: z.input<typeof walletUpdateSchema>,
): Promise<WalletDto> {
  const before = await getWallet(db, ctx.userId, id);
  const input = parsePartial(walletUpdateSchema, raw);
  const sets: string[] = [];
  const params: Param[] = [];
  const map: Record<string, [string, (v: never) => Param]> = {
    name: ["name", (v: string) => v],
    type: ["type", (v: string) => v],
    icon: ["icon", (v: string) => v],
    color: ["color", (v: string) => v],
    note: ["note", (v: string | null) => v],
    includeInTotal: ["include_in_total", (v: boolean) => b2i(v)],
    allowNegative: ["allow_negative", (v: boolean) => b2i(v)],
    archived: ["archived", (v: boolean) => b2i(v)],
  };
  for (const [k, [col, conv]] of Object.entries(map)) {
    const v = (input as Record<string, unknown>)[k];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      params.push(conv(v as never));
    }
  }
  if (input.archived && before.isDefault) throw new AppError("VALIDATION_ERROR", "Không thể lưu trữ ví mặc định.");
  if (input.isDefault && (input.archived ?? before.archived))
    throw new AppError("VALIDATION_ERROR", "Không thể đặt ví đã lưu trữ làm ví mặc định.");
  if (input.allowNegative === false && before.balance < 0)
    throw new AppError("VALIDATION_ERROR", "Ví đang âm, không thể bật chế độ không cho phép âm.");
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];
  if (sets.length)
    stmts.push(
      db.stmt(
        `UPDATE wallets SET ${sets.join(", ")}, updated_at = ? WHERE id = ? AND user_id = ?`,
        ...params,
        now,
        id,
        ctx.userId,
      ),
    );
  if (input.isDefault)
    stmts.push(
      db.stmt(`UPDATE user_settings SET default_wallet_id = ?, updated_at = ? WHERE user_id = ?`, id, now, ctx.userId),
    );
  stmts.push(auditStmt(db, ctx, "update", "wallet", id, before, input));
  try {
    await db.batch(stmts);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return getWallet(db, ctx.userId, id);
}

/** Reconcile: record an adjustment so the wallet matches the real-world balance. */
export async function reconcileWallet(db: Db, ctx: AuditCtx, id: string, actualBalance: number, note?: string) {
  const w = await getWallet(db, ctx.userId, id);
  const diff = actualBalance - w.balance;
  if (diff === 0) return { wallet: w, adjustment: null };
  const { tx } = await createTransaction(
    db,
    ctx.userId,
    {
      type: "adjustment",
      walletId: id,
      amount: diff,
      title: "Điều chỉnh số dư",
      note: note ?? `Đối soát: ${w.balance} → ${actualBalance}`,
    },
    { source: ctx.source, requestId: ctx.requestId },
  );
  return { wallet: await getWallet(db, ctx.userId, id), adjustment: tx };
}

/** The wallet a sentence refers to; the default one when it names none. */
export function pickWallet(wallets: WalletDto[], hint: string | null): WalletDto | null {
  if (!hint) return wallets.find((w) => w.isDefault) ?? wallets[0] ?? null;
  const n = hint.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").toLowerCase().trim();
  const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").toLowerCase();
  const typeHints: Record<string, string> = {
    "tien mat": "cash",
    cash: "cash",
    "ngan hang": "bank",
    "chuyen khoan": "bank",
    banking: "bank",
    bank: "bank",
    the: "bank",
    card: "bank",
    momo: "ewallet",
    zalopay: "ewallet",
    "zalo pay": "ewallet",
    vnpay: "ewallet",
    shopeepay: "ewallet",
    vi: "ewallet",
    ewallet: "ewallet",
  };
  return (
    wallets.find((w) => norm(w.name) === n) ??
    wallets.find((w) => norm(w.name).includes(n) || n.includes(norm(w.name))) ??
    (typeHints[n] ? wallets.find((w) => w.type === typeHints[n]) : undefined) ??
    null
  );
}

/**
 * Remove a wallet for good. Only when no entry still uses it (entries already deleted are purged with
 * it), so no balance or report changes; otherwise the owner is told what is left.
 */
export async function deleteWallet(db: Db, ctx: AuditCtx, id: string): Promise<void> {
  const w = await getWallet(db, ctx.userId, id);
  if (w.isDefault) throw new AppError("VALIDATION_ERROR", "Không thể xóa ví mặc định. Đặt ví khác làm mặc định trước.");
  const live = await db.first<{ n: number }>(
    `SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND (wallet_id = ? OR to_wallet_id = ?)`,
    ctx.userId,
    id,
    id,
  );
  if (live && live.n > 0)
    throw new AppError("CONFLICT", `Ví còn ${live.n} giao dịch. Xóa các giao dịch đó trước, hoặc lưu trữ ví để ẩn đi.`);
  await db.batch([
    db.stmt(`DELETE FROM transactions WHERE user_id = ? AND (wallet_id = ? OR to_wallet_id = ?)`, ctx.userId, id, id),
    auditStmt(db, ctx, "delete", "wallet", id, w, undefined),
    db.stmt(`DELETE FROM wallets WHERE id = ? AND user_id = ?`, id, ctx.userId),
  ]);
}
