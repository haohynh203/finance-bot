import {
  addDays,
  addMonths,
  budgetCreateSchema,
  budgetUpdateSchema,
  rangeFromDates,
  toLocalDate,
} from "@finance/shared";
import type { z } from "zod";
import { b2i, bool, type Db, type Param } from "../database/db";
import { mapDbError, notFound, AppError } from "../utils/errors";
import { newId } from "../utils/crypto";
import { auditStmt, type AuditCtx } from "./audit";

interface BudgetRow {
  id: string;
  name: string;
  category_id: string | null;
  amount: number;
  period: "monthly" | "custom";
  start_date: string | null;
  end_date: string | null;
  alert_thresholds: string;
  alerts_enabled: number;
  archived: number;
  created_at: number;
  category_name?: string | null;
  category_color?: string | null;
  category_icon?: string | null;
}

export function budgetPeriod(b: Pick<BudgetRow, "period" | "start_date" | "end_date">, now: number, tz: string) {
  if (b.period === "custom")
    return { key: `${b.start_date}_${b.end_date}`, ...rangeFromDates(b.start_date!, b.end_date!, tz) };
  const first = toLocalDate(now, tz).slice(0, 8) + "01";
  return { key: first.slice(0, 7), ...rangeFromDates(first, addDays(addMonths(first, 1), -1), tz) };
}

function spentStmt(db: Db, userId: string, categoryId: string | null, start: number, end: number) {
  return db.stmt(
    `SELECT COALESCE(SUM(CASE WHEN t.type = 'refund' THEN -t.amount ELSE t.amount END), 0) AS s
     FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.type IN ('expense','refund') AND t.occurred_at >= ? AND t.occurred_at < ?
       AND (? IS NULL OR t.category_id = ? OR c.parent_id = ?)`,
    userId,
    start,
    end,
    categoryId,
    categoryId,
    categoryId,
  );
}

/** One batch whatever the number of budgets: D1 limits the queries per request. */
async function budgetStatuses(db: Db, userId: string, rows: BudgetRow[], now: number, tz: string) {
  const periods = rows.map((b) => budgetPeriod(b, now, tz));
  const results = await db.batch(
    rows.map((b, i) => spentStmt(db, userId, b.category_id, periods[i]!.start, periods[i]!.end)),
  );
  return rows.map((b, i) => {
    const spent = Math.max(0, (results[i]!.results[0] as { s: number } | undefined)?.s ?? 0);
    return toStatus(b, periods[i]!, spent);
  });
}

function toStatus(b: BudgetRow, p: ReturnType<typeof budgetPeriod>, spent: number) {
  const percent = Math.round((spent * 1000) / b.amount) / 10;
  return {
    id: b.id,
    name: b.name,
    categoryId: b.category_id,
    categoryName: b.category_name ?? null,
    categoryColor: b.category_color ?? null,
    categoryIcon: b.category_icon ?? null,
    amount: b.amount,
    period: b.period,
    startDate: b.start_date,
    endDate: b.end_date,
    alertThresholds: JSON.parse(b.alert_thresholds) as number[],
    alertsEnabled: bool(b.alerts_enabled),
    archived: bool(b.archived),
    periodKey: p.key,
    periodFrom: p.from,
    periodTo: p.to,
    spent,
    remaining: b.amount - spent,
    percent,
    over: spent > b.amount,
  };
}
export type BudgetStatus = ReturnType<typeof toStatus>;

const SELECT = `SELECT b.*, c.name AS category_name, c.color AS category_color, c.icon AS category_icon FROM budgets b LEFT JOIN categories c ON c.id = b.category_id`;

export async function listBudgets(
  db: Db,
  userId: string,
  tz: string,
  now = Date.now(),
  includeArchived = false,
): Promise<BudgetStatus[]> {
  const rows = await db.all<BudgetRow>(
    `${SELECT} WHERE b.user_id = ? ${includeArchived ? "" : "AND b.archived = 0"} ORDER BY b.category_id IS NOT NULL, b.created_at`,
    userId,
  );
  return budgetStatuses(db, userId, rows, now, tz);
}

export async function getBudget(db: Db, userId: string, id: string, tz: string) {
  const r = await db.first<BudgetRow>(`${SELECT} WHERE b.id = ? AND b.user_id = ?`, id, userId);
  if (!r) throw notFound("Không tìm thấy ngân sách.");
  return (await budgetStatuses(db, userId, [r], Date.now(), tz))[0]!;
}

/** Daily spending counted by this budget (same category rules as its total), within its current period. */
export async function budgetSeries(db: Db, userId: string, id: string, tz: string, now = Date.now()) {
  const budget = await getBudget(db, userId, id, tz);
  const range = rangeFromDates(budget.periodFrom, budget.periodTo, tz);
  const rows = await db.all<{ at: number; amount: number }>(
    `SELECT t.occurred_at AS at, CASE WHEN t.type = 'refund' THEN -t.amount ELSE t.amount END AS amount
     FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.type IN ('expense','refund') AND t.occurred_at >= ? AND t.occurred_at < ?
       AND (? IS NULL OR t.category_id = ? OR c.parent_id = ?) LIMIT 5000`,
    userId,
    range.start,
    range.end,
    budget.categoryId,
    budget.categoryId,
    budget.categoryId,
  );
  const byDay = new Map<string, number>();
  for (const r of rows) {
    const day = toLocalDate(r.at, tz);
    byDay.set(day, (byDay.get(day) ?? 0) + r.amount);
  }
  const points: Array<{ date: string; income: number; expense: number; net: number }> = [];
  const today = toLocalDate(now, tz);
  for (let d = range.from; d <= range.to && d <= today && points.length < 400; d = addDays(d, 1)) {
    const expense = byDay.get(d) ?? 0;
    points.push({ date: d, income: 0, expense, net: -expense });
  }
  return points;
}

export async function createBudget(db: Db, ctx: AuditCtx, tz: string, raw: z.input<typeof budgetCreateSchema>) {
  const input = budgetCreateSchema.parse(raw);
  if (input.categoryId) {
    const c = await db.first<{ kind: string }>(
      `SELECT kind FROM categories WHERE id = ? AND user_id = ?`,
      input.categoryId,
      ctx.userId,
    );
    if (!c || c.kind !== "expense") throw new AppError("VALIDATION_ERROR", "Danh mục không hợp lệ.");
  }
  const id = newId();
  const now = Date.now();
  try {
    await db.batch([
      db.stmt(
        `INSERT INTO budgets (id, user_id, name, category_id, amount, period, start_date, end_date, alert_thresholds, alerts_enabled, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        ctx.userId,
        input.name,
        input.categoryId ?? null,
        input.amount,
        input.period,
        input.period === "custom" ? input.startDate! : null,
        input.period === "custom" ? input.endDate! : null,
        JSON.stringify([...new Set(input.alertThresholds)].sort((a, b) => a - b)),
        b2i(input.alertsEnabled),
        now,
        now,
      ),
      auditStmt(db, ctx, "create", "budget", id, undefined, input),
    ]);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return getBudget(db, ctx.userId, id, tz);
}

export async function updateBudget(
  db: Db,
  ctx: AuditCtx,
  tz: string,
  id: string,
  raw: z.input<typeof budgetUpdateSchema>,
) {
  const before = await getBudget(db, ctx.userId, id, tz);
  const input = budgetUpdateSchema.parse(raw);
  const sets: string[] = [];
  const params: Param[] = [];
  if (input.name !== undefined) {
    sets.push("name = ?");
    params.push(input.name);
  }
  if (input.amount !== undefined) {
    sets.push("amount = ?");
    params.push(input.amount);
  }
  if (input.alertThresholds !== undefined) {
    sets.push("alert_thresholds = ?");
    params.push(JSON.stringify([...new Set(input.alertThresholds)].sort((a, b) => a - b)));
  }
  if (input.alertsEnabled !== undefined) {
    sets.push("alerts_enabled = ?");
    params.push(b2i(input.alertsEnabled));
  }
  if (input.archived !== undefined) {
    sets.push("archived = ?");
    params.push(b2i(input.archived));
  }
  if (sets.length) {
    await db.batch([
      db.stmt(
        `UPDATE budgets SET ${sets.join(", ")}, updated_at = ? WHERE id = ? AND user_id = ?`,
        ...params,
        Date.now(),
        id,
        ctx.userId,
      ),
      auditStmt(db, ctx, "update", "budget", id, before, input),
    ]);
  }
  return getBudget(db, ctx.userId, id, tz);
}

export async function deleteBudget(db: Db, ctx: AuditCtx, id: string) {
  const n = await db.run(`DELETE FROM budgets WHERE id = ? AND user_id = ?`, id, ctx.userId);
  if (!n) throw notFound("Không tìm thấy ngân sách.");
  await db.batch([auditStmt(db, ctx, "delete", "budget", id)]);
}

export interface BudgetAlert {
  budget: BudgetStatus;
  threshold: number;
}

/**
 * Record every newly crossed threshold exactly once per (budget, period, threshold) via a UNIQUE row.
 * Returns only alerts that were newly inserted, so callers never send duplicates.
 */
export async function collectBudgetAlerts(
  db: Db,
  userId: string,
  tz: string,
  now = Date.now(),
  /** Statuses the caller just loaded; saves loading them again. */
  loaded?: BudgetStatus[],
): Promise<BudgetAlert[]> {
  const all = loaded ?? (await listBudgets(db, userId, tz, now));
  const budgets = all.filter((b) => b.alertsEnabled);
  // most people have no budget alerts at all: nothing else to ask the database
  if (!budgets.length) return [];
  const enabled = await db.first<{ budget_alerts: number }>(
    `SELECT budget_alerts FROM user_settings WHERE user_id = ?`,
    userId,
  );
  if (enabled && !enabled.budget_alerts) return [];
  const crossed = budgets.flatMap((budget) =>
    budget.alertThresholds.filter((t) => budget.percent >= t).map((threshold) => ({ budget, threshold })),
  );
  const results = await db.batch(
    crossed.map(({ budget: b, threshold }) =>
      db.stmt(
        `INSERT INTO budget_alerts (id, budget_id, user_id, period_key, threshold, spent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (budget_id, period_key, threshold) DO NOTHING`,
        newId(),
        b.id,
        userId,
        b.periodKey,
        threshold,
        b.spent,
        now,
      ),
    ),
  );
  const fresh = crossed.filter((_, i) => (results[i]?.meta.changes ?? 0) > 0);
  // Only notify the highest newly crossed threshold of each budget
  return budgets.flatMap((budget) => {
    const thresholds = fresh.filter((f) => f.budget === budget).map((f) => f.threshold);
    return thresholds.length ? [{ budget, threshold: Math.max(...thresholds) }] : [];
  });
}
