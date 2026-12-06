import { debtCreateSchema, debtPaySchema, personKey, toLocalDate } from "@finance/shared";
import type { z } from "zod";
import type { Db } from "../database/db";
import { newId } from "../utils/crypto";
import { AppError, notFound } from "../utils/errors";
import { auditStmt, type AuditCtx } from "./audit";

/**
 * Debts are a book of their own: "mượn Hậu 1tr6" records who owes whom and changes no wallet, so balances
 * keep matching the bank app and the debt never shows up as income or expense.
 *
 * Older versions linked a matching bank transaction to the debt (turning it into an adjustment). Nothing
 * links any more, but those old links are still undone when their debt or repayment is removed.
 */

interface DebtRow {
  id: string;
  person: string;
  direction: "lent" | "borrowed";
  amount: number;
  paid: number;
  due_date: string | null;
  note: string | null;
  status: "open" | "settled";
  created_at: number;
}

function dayDiff(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

const dto = (r: DebtRow, today: string) => ({
  id: r.id,
  person: r.person,
  direction: r.direction,
  amount: r.amount,
  paid: r.paid,
  remaining: r.amount - r.paid,
  percent: Math.round((r.paid * 100) / r.amount),
  dueDate: r.due_date,
  daysUntilDue: r.due_date ? dayDiff(today, r.due_date) : null,
  note: r.note,
  status: r.status,
  createdAt: r.created_at,
});
export type DebtDto = ReturnType<typeof dto>;

export async function listDebts(db: Db, userId: string, tz: string, includeSettled = false): Promise<DebtDto[]> {
  const rows = await db.all<DebtRow>(
    `SELECT * FROM debts WHERE user_id = ? ${includeSettled ? "" : "AND status = 'open'"}
     ORDER BY status, due_date IS NULL, due_date, created_at DESC LIMIT 200`,
    userId,
  );
  const today = toLocalDate(Date.now(), tz);
  return rows.map((r) => dto(r, today));
}

export async function getDebt(db: Db, userId: string, id: string, tz: string): Promise<DebtDto> {
  const r = await db.first<DebtRow>(`SELECT * FROM debts WHERE id = ? AND user_id = ?`, id, userId);
  if (!r) throw notFound("Không tìm thấy khoản nợ.");
  return dto(r, toLocalDate(Date.now(), tz));
}

/** The open debt with this person in this direction (the oldest first), if any. */
export async function findOpenDebt(db: Db, userId: string, person: string, direction: "lent" | "borrowed") {
  return db.first<{ id: string }>(
    `SELECT id FROM debts WHERE user_id = ? AND person_key = ? AND direction = ? AND status = 'open' ORDER BY created_at LIMIT 1`,
    userId,
    personKey(person),
    direction,
  );
}

/** Legacy: give transactions linked by older versions their old type and title back, and forget the links. */
function unlinkStmts(db: Db, userId: string, where: "debt_id" | "payment_id" | "tx_id", value: string) {
  return [
    db.stmt(
      `UPDATE transactions SET
         type = CASE WHEN amount > 0 THEN 'income' ELSE 'expense' END,
         amount = ABS(amount),
         title = (SELECT prev_title FROM debt_links l WHERE l.tx_id = transactions.id),
         version = version + 1, updated_at = ?
       WHERE user_id = ? AND type = 'adjustment'
         AND id IN (SELECT tx_id FROM debt_links WHERE user_id = ? AND ${where} = ?)`,
      Date.now(),
      userId,
      userId,
      value,
    ),
    db.stmt(`DELETE FROM debt_links WHERE user_id = ? AND ${where} = ?`, userId, value),
  ];
}

/**
 * Record a debt. It is a note only: wallets and transactions do not change.
 */
export async function createDebt(
  db: Db,
  ctx: AuditCtx,
  tz: string,
  raw: z.input<typeof debtCreateSchema>,
): Promise<DebtDto> {
  const i = debtCreateSchema.parse(raw);
  const id = newId();
  const now = Date.now();
  await db.batch([
    db.stmt(
      `INSERT INTO debts (id, user_id, person, person_key, direction, amount, due_date, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      ctx.userId,
      i.person,
      personKey(i.person),
      i.direction,
      i.amount,
      i.dueDate ?? null,
      i.note ?? null,
      now,
      now,
    ),
    auditStmt(db, ctx, "create", "debt", id, undefined, i),
  ]);
  return getDebt(db, ctx.userId, id, tz);
}

function paymentStmts(db: Db, ctx: AuditCtx, before: DebtDto, paymentId: string, amount: number) {
  const now = Date.now();
  return [
    db.stmt(
      `INSERT INTO debt_payments (id, debt_id, user_id, amount, created_at) VALUES (?, ?, ?, ?, ?)`,
      paymentId,
      before.id,
      ctx.userId,
      amount,
      now,
    ),
    // no guard in the WHERE on purpose: two taps at once would push paid above amount, the CHECK
    // fails, and the whole batch is rolled back
    db.stmt(
      `UPDATE debts SET paid = paid + ?1, status = CASE WHEN paid + ?1 >= amount THEN 'settled' ELSE 'open' END, updated_at = ?2
       WHERE id = ?3 AND user_id = ?4`,
      amount,
      now,
      before.id,
      ctx.userId,
    ),
    auditStmt(db, ctx, "pay", "debt", before.id, before, { amount }),
  ];
}

async function openDebt(db: Db, ctx: AuditCtx, tz: string, id: string) {
  const d = await getDebt(db, ctx.userId, id, tz);
  if (d.status !== "open") throw new AppError("CONFLICT", "Khoản nợ này đã trả xong.");
  return d;
}

function checkAmount(d: DebtDto, amount: number) {
  if (amount > d.remaining)
    throw new AppError("VALIDATION_ERROR", `Số tiền lớn hơn phần còn nợ (${d.remaining.toLocaleString("vi-VN")}đ).`);
}

/** A repayment, in full by default. More than what is left is refused rather than silently capped. */
export async function payDebt(
  db: Db,
  ctx: AuditCtx,
  tz: string,
  id: string,
  raw: z.input<typeof debtPaySchema>,
): Promise<{ debt: DebtDto; paymentId: string; amount: number }> {
  const i = debtPaySchema.parse(raw);
  const before = await openDebt(db, ctx, tz, id);
  const amount = i.amount ?? before.remaining;
  checkAmount(before, amount);
  const paymentId = newId();
  await db.batch(paymentStmts(db, ctx, before, paymentId, amount));
  return { debt: await getDebt(db, ctx.userId, id, tz), paymentId, amount };
}

/** Remove a debt. Linked bank transactions count as income/expense again; no wallet changes. */
export async function deleteDebt(db: Db, ctx: AuditCtx, id: string): Promise<void> {
  const debt = await db.first<{ id: string }>(`SELECT id FROM debts WHERE id = ? AND user_id = ?`, id, ctx.userId);
  if (!debt) throw notFound("Không tìm thấy khoản nợ.");
  await db.batch([
    ...unlinkStmts(db, ctx.userId, "debt_id", id),
    db.stmt(`DELETE FROM debt_payments WHERE debt_id = ? AND user_id = ?`, id, ctx.userId),
    db.stmt(`DELETE FROM debts WHERE id = ? AND user_id = ?`, id, ctx.userId),
    auditStmt(db, ctx, "delete", "debt", id),
  ]);
}

/** Undo one repayment: the debt is open again and a linked bank transaction counts as before. */
export async function undoDebtPayment(db: Db, ctx: AuditCtx, paymentId: string): Promise<void> {
  const p = await db.first<{ debt_id: string; amount: number }>(
    `SELECT debt_id, amount FROM debt_payments WHERE id = ? AND user_id = ?`,
    paymentId,
    ctx.userId,
  );
  if (!p) throw notFound("Không tìm thấy lần trả này.");
  await db.batch([
    ...unlinkStmts(db, ctx.userId, "payment_id", paymentId),
    db.stmt(`DELETE FROM debt_payments WHERE id = ? AND user_id = ?`, paymentId, ctx.userId),
    db.stmt(
      `UPDATE debts SET paid = MAX(0, paid - ?), status = 'open', updated_at = ? WHERE id = ? AND user_id = ?`,
      p.amount,
      Date.now(),
      p.debt_id,
      ctx.userId,
    ),
    auditStmt(db, ctx, "undo_pay", "debt", p.debt_id, undefined, { paymentId }),
  ]);
}

/** Totals for the summary line: what others owe the owner, and what the owner owes. */
export function debtTotals(list: DebtDto[]) {
  const open = list.filter((d) => d.status === "open");
  return {
    owedToMe: open.filter((d) => d.direction === "lent").reduce((s, d) => s + d.remaining, 0),
    iOwe: open.filter((d) => d.direction === "borrowed").reduce((s, d) => s + d.remaining, 0),
  };
}
