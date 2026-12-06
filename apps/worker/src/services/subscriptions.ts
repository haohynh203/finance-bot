import {
  addDays,
  addMonths,
  diffDays,
  subscriptionCreateSchema,
  subscriptionPaySchema,
  subscriptionUpdateSchema,
  toLocalDate,
  startOfLocalDay,
  type BillingCycle,
} from "@finance/shared";
import type { z } from "zod";
import { b2i, bool, type Db, type Param } from "../database/db";
import { AppError, mapDbError, notFound } from "../utils/errors";
import { newId } from "../utils/crypto";
import { auditStmt, type AuditCtx } from "./audit";
import { computeDeltas, getTransaction } from "./ledger";

interface SubRow {
  id: string;
  user_id: string;
  name: string;
  amount: number;
  currency: string;
  cycle: BillingCycle;
  custom_days: number | null;
  next_due_date: string;
  wallet_id: string | null;
  category_id: string | null;
  auto_record: number;
  reminder_days: string;
  manage_url: string | null;
  note: string | null;
  status: "active" | "paused" | "cancelled";
  anchor_day: number | null;
}

export function nextDueDate(
  current: string,
  cycle: BillingCycle,
  customDays: number | null,
  anchorDay?: number | null,
): string {
  const months = (n: number) => {
    const first = addMonths(current.slice(0, 8) + "01", n);
    const lastDay = Number(addDays(addMonths(first, 1), -1).slice(8));
    return first.slice(0, 8) + String(Math.min(anchorDay ?? Number(current.slice(8)), lastDay)).padStart(2, "0");
  };
  switch (cycle) {
    case "weekly":
      return addDays(current, 7);
    case "monthly":
      return months(1);
    case "quarterly":
      return months(3);
    case "yearly":
      return months(12);
    case "custom":
      return addDays(current, customDays ?? 30);
  }
}

export function subDto(s: SubRow, today: string) {
  return {
    id: s.id,
    name: s.name,
    amount: s.amount,
    currency: s.currency,
    cycle: s.cycle,
    customDays: s.custom_days,
    nextDueDate: s.next_due_date,
    daysUntilDue: diffDays(today, s.next_due_date),
    anchorDay: s.anchor_day,
    walletId: s.wallet_id,
    categoryId: s.category_id,
    autoRecord: bool(s.auto_record),
    reminderDays: JSON.parse(s.reminder_days) as number[],
    manageUrl: s.manage_url,
    note: s.note,
    status: s.status,
  };
}
export type SubDto = ReturnType<typeof subDto>;

export async function listSubscriptions(db: Db, userId: string, tz: string) {
  const today = toLocalDate(Date.now(), tz);
  const rows = await db.all<SubRow>(
    `SELECT * FROM subscriptions WHERE user_id = ? AND status <> 'cancelled' ORDER BY status, next_due_date`,
    userId,
  );
  return rows.map((r) => subDto(r, today));
}

async function getRow(db: Db, userId: string, id: string) {
  const r = await db.first<SubRow>(`SELECT * FROM subscriptions WHERE id = ? AND user_id = ?`, id, userId);
  if (!r) throw notFound("Không tìm thấy dịch vụ.");
  return r;
}

export async function getSubscription(db: Db, userId: string, id: string, tz: string) {
  return subDto(await getRow(db, userId, id), toLocalDate(Date.now(), tz));
}

async function assertRefs(db: Db, userId: string, walletId?: string | null, categoryId?: string | null) {
  if (walletId && !(await db.first(`SELECT 1 AS x FROM wallets WHERE id = ? AND user_id = ?`, walletId, userId)))
    throw new AppError("VALIDATION_ERROR", "Ví không tồn tại.");
  if (
    categoryId &&
    !(await db.first(
      `SELECT 1 AS x FROM categories WHERE id = ? AND user_id = ? AND kind = 'expense'`,
      categoryId,
      userId,
    ))
  )
    throw new AppError("VALIDATION_ERROR", "Danh mục không hợp lệ.");
}

export async function createSubscription(
  db: Db,
  ctx: AuditCtx,
  tz: string,
  raw: z.input<typeof subscriptionCreateSchema>,
) {
  const i = subscriptionCreateSchema.parse(raw);
  await assertRefs(db, ctx.userId, i.walletId, i.categoryId);
  if (i.autoRecord && !i.walletId) throw new AppError("VALIDATION_ERROR", "Tự động ghi nhận cần chọn ví thanh toán.");
  const id = newId();
  const now = Date.now();
  await db.batch([
    db.stmt(
      `INSERT INTO subscriptions (id, user_id, name, amount, currency, cycle, custom_days, next_due_date, wallet_id, category_id, auto_record, reminder_days, manage_url, note, created_at, updated_at, anchor_day)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      ctx.userId,
      i.name,
      i.amount,
      i.currency,
      i.cycle,
      i.cycle === "custom" ? i.customDays! : null,
      i.nextDueDate,
      i.walletId ?? null,
      i.categoryId ?? null,
      b2i(i.autoRecord),
      JSON.stringify(i.reminderDays),
      i.manageUrl ?? null,
      i.note ?? null,
      now,
      now,
      Number(i.nextDueDate.slice(8)),
    ),
    auditStmt(db, ctx, "create", "subscription", id, undefined, i),
  ]);
  return getSubscription(db, ctx.userId, id, tz);
}

export async function updateSubscription(
  db: Db,
  ctx: AuditCtx,
  tz: string,
  id: string,
  raw: z.input<typeof subscriptionUpdateSchema>,
) {
  const before = await getRow(db, ctx.userId, id);
  const i = subscriptionUpdateSchema.parse(raw);
  await assertRefs(db, ctx.userId, i.walletId, i.categoryId);
  const cycle = i.cycle ?? before.cycle;
  const customDays = i.customDays === undefined ? before.custom_days : i.customDays;
  if (cycle === "custom" && !customDays) throw new AppError("VALIDATION_ERROR", "Chu kỳ tùy chỉnh cần số ngày.");
  const walletId = i.walletId === undefined ? before.wallet_id : i.walletId;
  if ((i.autoRecord ?? bool(before.auto_record)) && !walletId)
    throw new AppError("VALIDATION_ERROR", "Tự động ghi nhận cần chọn ví thanh toán.");
  const cols: Record<string, string> = {
    name: "name",
    amount: "amount",
    cycle: "cycle",
    customDays: "custom_days",
    nextDueDate: "next_due_date",
    walletId: "wallet_id",
    categoryId: "category_id",
    autoRecord: "auto_record",
    reminderDays: "reminder_days",
    manageUrl: "manage_url",
    note: "note",
    status: "status",
  };
  const sets: string[] = [];
  const params: Param[] = [];
  for (const [k, col] of Object.entries(cols)) {
    const v = (i as Record<string, unknown>)[k];
    if (v === undefined) continue;
    sets.push(`${col} = ?`);
    params.push(typeof v === "boolean" ? b2i(v) : Array.isArray(v) ? JSON.stringify(v) : (v as Param));
  }
  // The edit form always sends the date; only a real change moves the billing day.
  if (i.nextDueDate && i.nextDueDate !== before.next_due_date) {
    sets.push("anchor_day = ?");
    params.push(Number(i.nextDueDate.slice(8)));
  }
  if (sets.length) {
    await db.batch([
      db.stmt(
        `UPDATE subscriptions SET ${sets.join(", ")}, updated_at = ? WHERE id = ? AND user_id = ?`,
        ...params,
        Date.now(),
        id,
        ctx.userId,
      ),
      auditStmt(db, ctx, "update", "subscription", id, before, i),
    ]);
  }
  return getSubscription(db, ctx.userId, id, tz);
}

/**
 * Confirm the current due period as paid: records the expense, moves the due date and writes the
 * payment row in ONE batch. UNIQUE(subscription_id, due_date) makes a double confirm roll back.
 * `expectedDueDate` pins the period the user saw (stale buttons cannot pay the next period).
 */
export async function paySubscription(
  db: Db,
  ctx: AuditCtx,
  tz: string,
  id: string,
  raw: z.input<typeof subscriptionPaySchema> = {},
  expectedDueDate?: string,
) {
  const sub = await getRow(db, ctx.userId, id);
  const input = subscriptionPaySchema.parse(raw);
  if (sub.status !== "active") throw new AppError("CONFLICT", "Dịch vụ đang tạm dừng hoặc đã hủy.");
  if (expectedDueDate && expectedDueDate !== sub.next_due_date)
    throw new AppError("CONFLICT", "Kỳ thanh toán này đã được xử lý.");
  const walletId = input.walletId ?? sub.wallet_id;
  if (!walletId) throw new AppError("VALIDATION_ERROR", "Chọn ví thanh toán.");
  const wallet = await db.first<{ currency: string; archived: number }>(
    `SELECT currency, archived FROM wallets WHERE id = ? AND user_id = ?`,
    walletId,
    ctx.userId,
  );
  if (!wallet || wallet.archived) throw new AppError("VALIDATION_ERROR", "Ví không hợp lệ.");
  if (wallet.currency !== sub.currency && input.amount === undefined)
    throw new AppError("VALIDATION_ERROR", `Nhập số tiền thực trả bằng ${wallet.currency}.`);
  const amount = input.amount ?? sub.amount;
  const txId = newId();
  const now = Date.now();
  const due = sub.next_due_date;
  const today = toLocalDate(now, tz);
  const occurredAt = ctx.source === "subscription" && due < today ? startOfLocalDay(due, tz) + 12 * 3600_000 : now;
  const { walletDelta } = computeDeltas("expense", amount);
  try {
    await db.batch([
      db.stmt(
        `INSERT INTO transactions (id, user_id, wallet_id, type, amount, currency, wallet_delta, category_id, title, occurred_at, source, idempotency_key, created_at, updated_at)
               VALUES (?, ?, ?, 'expense', ?, ?, ?, ?, ?, ?, 'subscription', ?, ?, ?)`,
        txId,
        ctx.userId,
        walletId,
        amount,
        wallet.currency,
        walletDelta,
        sub.category_id,
        sub.name,
        occurredAt,
        `sub:${id}:${due}`,
        now,
        now,
      ),
      db.stmt(
        `UPDATE wallets SET balance = balance + ?, updated_at = ? WHERE id = ? AND user_id = ?`,
        walletDelta,
        now,
        walletId,
        ctx.userId,
      ),
      db.stmt(
        `INSERT INTO subscription_payments (id, subscription_id, user_id, due_date, status, amount, transaction_id, created_at) VALUES (?, ?, ?, ?, 'paid', ?, ?, ?)`,
        newId(),
        id,
        ctx.userId,
        due,
        amount,
        txId,
        now,
      ),
      db.stmt(
        `UPDATE subscriptions SET next_due_date = ?, updated_at = ? WHERE id = ? AND next_due_date = ?`,
        nextDueDate(due, sub.cycle, sub.custom_days, sub.anchor_day),
        now,
        id,
        due,
      ),
      auditStmt(db, ctx, "pay", "subscription", id, { due }, { amount, walletId, transactionId: txId }),
    ]);
  } catch (e) {
    const mapped = mapDbError(e);
    if (mapped?.code === "DUPLICATE") throw new AppError("CONFLICT", "Kỳ thanh toán này đã được xử lý.");
    throw mapped ?? e;
  }
  return {
    subscription: await getSubscription(db, ctx.userId, id, tz),
    transaction: await getTransaction(db, ctx.userId, txId),
  };
}

export async function skipSubscription(db: Db, ctx: AuditCtx, tz: string, id: string, expectedDueDate?: string) {
  const sub = await getRow(db, ctx.userId, id);
  if (sub.status !== "active") throw new AppError("CONFLICT", "Dịch vụ đang tạm dừng hoặc đã hủy.");
  if (expectedDueDate && expectedDueDate !== sub.next_due_date)
    throw new AppError("CONFLICT", "Kỳ thanh toán này đã được xử lý.");
  const due = sub.next_due_date;
  const now = Date.now();
  try {
    await db.batch([
      db.stmt(
        `INSERT INTO subscription_payments (id, subscription_id, user_id, due_date, status, amount, created_at) VALUES (?, ?, ?, ?, 'skipped', 0, ?)`,
        newId(),
        id,
        ctx.userId,
        due,
        now,
      ),
      db.stmt(
        `UPDATE subscriptions SET next_due_date = ?, updated_at = ? WHERE id = ? AND next_due_date = ?`,
        nextDueDate(due, sub.cycle, sub.custom_days, sub.anchor_day),
        now,
        id,
        due,
      ),
      auditStmt(db, ctx, "skip", "subscription", id, { due }),
    ]);
  } catch (e) {
    const mapped = mapDbError(e);
    if (mapped?.code === "DUPLICATE") throw new AppError("CONFLICT", "Kỳ thanh toán này đã được xử lý.");
    throw mapped ?? e;
  }
  return getSubscription(db, ctx.userId, id, tz);
}

export async function paymentHistory(db: Db, userId: string, id: string) {
  await getRow(db, userId, id);
  return db.all(
    `SELECT id, due_date AS dueDate, status, amount, transaction_id AS transactionId, created_at AS createdAt FROM subscription_payments WHERE subscription_id = ? AND user_id = ? ORDER BY due_date DESC LIMIT 60`,
    id,
    userId,
  );
}
