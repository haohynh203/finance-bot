import {
  addDays,
  addMonths,
  localParts,
  previousRange,
  rangeFromDates,
  toLocalDate,
  type DateRange,
} from "@finance/shared";
import type { Db } from "../database/db";

/** All statistics are computed in SQL from the ledger — never by AI, never hardcoded. */

export interface Summary {
  income: number;
  expense: number;
  refunds: number;
  net: number;
  count: number;
}

export async function summary(db: Db, userId: string, start: number, end: number): Promise<Summary> {
  const r = await db.first<{ income: number; expense: number; refunds: number; count: number }>(
    `SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount END), 0) AS income,
            COALESCE(SUM(CASE WHEN type = 'expense' THEN amount END), 0) AS expense,
            COALESCE(SUM(CASE WHEN type = 'refund' THEN amount END), 0) AS refunds,
            COUNT(CASE WHEN type IN ('income','expense','refund') THEN 1 END) AS count
     FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND occurred_at >= ? AND occurred_at < ?`,
    userId,
    start,
    end,
  );
  const income = r?.income ?? 0;
  const expense = (r?.expense ?? 0) - (r?.refunds ?? 0);
  return { income, expense, refunds: r?.refunds ?? 0, net: income - expense, count: r?.count ?? 0 };
}

export interface CategoryStat {
  categoryId: string | null;
  name: string;
  color: string;
  icon: string;
  total: number;
  count: number;
  previousTotal?: number;
  change?: number | null;
}

export interface TagStat {
  tag: string;
  income: number;
  expense: number;
  net: number;
  count: number;
}

/** Totals per tag (useful for trips/events spanning several categories). */
export async function byTag(db: Db, userId: string, start: number, end: number): Promise<TagStat[]> {
  const rows = await db.all<{ tag: string; income: number; expense: number; count: number }>(
    `SELECT tg.tag,
            COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount END), 0) AS income,
            COALESCE(SUM(CASE WHEN t.type = 'expense' THEN t.amount WHEN t.type = 'refund' THEN -t.amount END), 0) AS expense,
            COUNT(*) AS count
     FROM transaction_tags tg
     JOIN transactions t ON t.id = tg.transaction_id
     WHERE tg.user_id = ? AND t.user_id = ? AND t.deleted_at IS NULL
       AND t.type IN ('income','expense','refund') AND t.occurred_at >= ? AND t.occurred_at < ?
     GROUP BY tg.tag
     ORDER BY expense DESC, income DESC
     LIMIT 30`,
    userId,
    userId,
    start,
    end,
  );
  return rows.map((r) => ({ ...r, net: r.income - r.expense }));
}

/** Totals per top-level category (children roll up into their parent). Refunds reduce expense categories. */
export async function byCategory(
  db: Db,
  userId: string,
  start: number,
  end: number,
  kind: "income" | "expense" = "expense",
): Promise<CategoryStat[]> {
  const types = kind === "income" ? "('income')" : "('expense','refund')";
  const rows = await db.all<{
    cid: string | null;
    name: string | null;
    color: string | null;
    icon: string | null;
    total: number;
    count: number;
  }>(
    `SELECT COALESCE(p.id, c.id) AS cid, COALESCE(p.name, c.name) AS name, COALESCE(p.color, c.color) AS color, COALESCE(p.icon, c.icon) AS icon,
            SUM(CASE WHEN t.type = 'refund' THEN -t.amount ELSE t.amount END) AS total, COUNT(*) AS count
     FROM transactions t LEFT JOIN categories c ON c.id = t.category_id LEFT JOIN categories p ON p.id = c.parent_id
     WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.type IN ${types} AND t.occurred_at >= ? AND t.occurred_at < ?
     GROUP BY cid ORDER BY total DESC`,
    userId,
    start,
    end,
  );
  return rows.map((r) => ({
    categoryId: r.cid,
    name: r.name ?? "Chưa phân loại",
    color: r.color ?? "#94a3b8",
    icon: r.icon ?? "tag",
    total: r.total,
    count: r.count,
  }));
}

function tzOffsetMs(ts: number, tz: string): number {
  const p = localParts(ts, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ts / 60000) * 60000;
}

export interface SeriesPoint {
  date: string;
  income: number;
  expense: number;
  net: number;
}

/** Income/expense per local day (or month when the range is long). */
export async function timeseries(
  db: Db,
  userId: string,
  range: DateRange,
  tz: string,
): Promise<{ granularity: "day" | "month"; points: SeriesPoint[] }> {
  const days = Math.round((range.end - range.start) / 86_400_000);
  const granularity = days > 62 ? "month" : "day";
  const off = tzOffsetMs(range.start, tz);
  const bucket =
    granularity === "day"
      ? `strftime('%Y-%m-%d', (occurred_at + ${off}) / 1000, 'unixepoch')`
      : `strftime('%Y-%m', (occurred_at + ${off}) / 1000, 'unixepoch')`;
  const rows = await db.all<{ b: string; income: number; expense: number }>(
    `SELECT ${bucket} AS b,
            COALESCE(SUM(CASE WHEN type = 'income' THEN amount END), 0) AS income,
            COALESCE(SUM(CASE WHEN type = 'expense' THEN amount WHEN type = 'refund' THEN -amount END), 0) AS expense
     FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND occurred_at >= ? AND occurred_at < ?
     GROUP BY b ORDER BY b`,
    userId,
    range.start,
    range.end,
  );
  const map = new Map(rows.map((r) => [r.b, r]));
  const points: SeriesPoint[] = [];
  if (granularity === "day") {
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
      const r = map.get(d);
      points.push({
        date: d,
        income: r?.income ?? 0,
        expense: r?.expense ?? 0,
        net: (r?.income ?? 0) - (r?.expense ?? 0),
      });
    }
  } else {
    for (let d = range.from.slice(0, 7) + "-01"; d <= range.to; d = addMonths(d, 1)) {
      const r = map.get(d.slice(0, 7));
      points.push({
        date: d.slice(0, 7),
        income: r?.income ?? 0,
        expense: r?.expense ?? 0,
        net: (r?.income ?? 0) - (r?.expense ?? 0),
      });
    }
  }
  return { granularity, points };
}

export async function totalBalance(db: Db, userId: string): Promise<number> {
  const r = await db.first<{ t: number }>(
    `SELECT COALESCE(SUM(balance), 0) AS t FROM wallets WHERE user_id = ? AND archived = 0 AND include_in_total = 1`,
    userId,
  );
  return r?.t ?? 0;
}

/** Net worth at the end of each day in the range: walk backwards from the current total using ledger deltas. */
export async function balanceHistory(
  db: Db,
  userId: string,
  range: DateRange,
  tz: string,
  currentBalance?: number | Promise<number>,
): Promise<Array<{ date: string; balance: number }>> {
  const off = tzOffsetMs(range.start, tz);
  const [cur, rows] = await Promise.all([
    currentBalance ?? totalBalance(db, userId),
    db.all<{ d: string; delta: number }>(
      `SELECT strftime('%Y-%m-%d', (t.occurred_at + ${off}) / 1000, 'unixepoch') AS d,
              SUM(CASE WHEN w.include_in_total = 1 AND w.archived = 0 THEN t.wallet_delta ELSE 0 END)
              + SUM(CASE WHEN tw.include_in_total = 1 AND tw.archived = 0 THEN t.to_wallet_delta ELSE 0 END) AS delta
       FROM transactions t JOIN wallets w ON w.id = t.wallet_id LEFT JOIN wallets tw ON tw.id = t.to_wallet_id
       WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.occurred_at >= ?
       GROUP BY d`,
      userId,
      range.start,
    ),
  ]);
  const deltas = new Map(rows.map((r) => [r.d, r.delta]));
  const today = toLocalDate(Date.now(), tz);
  // future-dated deltas after `range.to` (and after today) are removed first
  let bal = cur;
  for (const [d, delta] of deltas) if (d > range.to) bal -= delta;
  const out: Array<{ date: string; balance: number }> = [];
  for (let d = range.to; d >= range.from; d = addDays(d, -1)) {
    if (d <= today) out.push({ date: d, balance: bal });
    bal -= deltas.get(d) ?? 0;
  }
  return out.reverse();
}

export async function monthlyComparison(db: Db, userId: string, tz: string, months = 6) {
  const today = toLocalDate(Date.now(), tz);
  const first = addMonths(today.slice(0, 8) + "01", -(months - 1));
  const range = rangeFromDates(first, addDays(addMonths(today.slice(0, 8) + "01", 1), -1), tz);
  // six months is always long enough for timeseries() to bucket by month
  const { points } = await timeseries(db, userId, range, tz);
  return points;
}

export interface FullReport {
  range: { from: string; to: string };
  summary: Summary;
  previous: Summary;
  change: { income: number | null; expense: number | null };
  avgDailyExpense: number;
  topCategories: CategoryStat[];
  incomeCategories: CategoryStat[];
}

const pct = (cur: number, prev: number) =>
  prev === 0 ? null : Math.round(((cur - prev) * 1000) / Math.abs(prev)) / 10;

export async function buildReport(db: Db, userId: string, range: DateRange, tz: string): Promise<FullReport> {
  const prev = previousRange(range, tz);
  const [s, p, top, prevTop, inc] = await Promise.all([
    summary(db, userId, range.start, range.end),
    summary(db, userId, prev.start, prev.end),
    byCategory(db, userId, range.start, range.end, "expense"),
    byCategory(db, userId, prev.start, prev.end, "expense"),
    byCategory(db, userId, range.start, range.end, "income"),
  ]);
  const prevMap = new Map(prevTop.map((c) => [c.categoryId, c.total]));
  const today = toLocalDate(Date.now(), tz);
  const lastDay = range.to < today ? range.to : today;
  const days = Math.max(1, Math.round((rangeFromDates(range.from, lastDay, tz).end - range.start) / 86_400_000));
  return {
    range: { from: range.from, to: range.to },
    summary: s,
    previous: p,
    change: { income: pct(s.income, p.income), expense: pct(s.expense, p.expense) },
    avgDailyExpense: Math.round(s.expense / days),
    topCategories: top.slice(0, 10).map((c) => {
      const previousTotal = prevMap.get(c.categoryId) ?? 0;
      return { ...c, previousTotal, change: pct(c.total, previousTotal) };
    }),
    incomeCategories: inc,
  };
}
