import { periodRange } from "@finance/shared";
import type { Db } from "../database/db";
import { italic, esc } from "../utils/telegramHtml";
import { formatVnd } from "@finance/shared";
import { listBudgets, type BudgetStatus } from "./budgets";
import type { TxDto } from "./ledger";

/** Show a budget line only from this share of the limit; below it, it is noise. */
const BUDGET_HINT_FROM_PERCENT = 70;

/**
 * One short line under a freshly saved expense, only when it says something: how much was spent today
 * (once it is more than this one item) and a budget that is getting full. Empty string otherwise.
 */
export async function afterSaveHint(
  db: Db,
  userId: string,
  tz: string,
  tx: TxDto,
  /** Budget statuses loaded after the save, if the caller has them. */
  loaded?: BudgetStatus[],
): Promise<string> {
  if (tx.type !== "expense") return "";
  const day = periodRange("today", Date.now(), tz);
  const [today, budgets] = await Promise.all([
    db.first<{ n: number; total: number | null }>(
      `SELECT COUNT(*) AS n, SUM(amount) AS total FROM transactions
       WHERE user_id = ? AND type = 'expense' AND deleted_at IS NULL AND occurred_at >= ? AND occurred_at < ?`,
      userId,
      day.start,
      day.end,
    ),
    loaded ?? listBudgets(db, userId, tz),
  ]);
  const lines: string[] = [];
  if ((today?.n ?? 0) >= 2) lines.push(`Hôm nay đã chi ${formatVnd(today?.total ?? 0)}`);
  const budget = budgets
    .filter((b) => (b.categoryId === null || b.categoryId === tx.categoryId) && b.percent >= BUDGET_HINT_FROM_PERCENT)
    .sort((a, b) => b.percent - a.percent)[0];
  if (budget)
    lines.push(
      budget.over
        ? `⚠️ Ngân sách ${esc(budget.name)} đã vượt ${formatVnd(-budget.remaining)}`
        : `Ngân sách ${esc(budget.name)}: ${Math.round(budget.percent)}%, còn ${formatVnd(budget.remaining)}`,
    );
  return lines.length ? italic(lines.join("\n")) : "";
}
