import { periodRange, toLocalDate, type DateRange } from "@finance/shared";
import type { Db } from "../database/db";
import { listBudgets } from "./budgets";
import { debtTotals, listDebts } from "./debts";
import { listTransactions } from "./ledger";
import { balanceHistory, byCategory, monthlyComparison, summary, timeseries, totalBalance } from "./reports";
import { listGoals } from "./savings";
import { listSubscriptions } from "./subscriptions";

export async function dashboard(db: Db, userId: string, tz: string, range: DateRange) {
  const month = periodRange("month", Date.now(), tz);
  const balanceP = totalBalance(db, userId);
  const monthSumP = summary(db, userId, month.start, month.end);
  const [balance, monthSum, rangeSum, series, categories, history, comparison, budgets, goals, subs, recent, debts] =
    await Promise.all([
      balanceP,
      monthSumP,
      range.start === month.start && range.end === month.end ? monthSumP : summary(db, userId, range.start, range.end),
      timeseries(db, userId, range, tz),
      byCategory(db, userId, range.start, range.end),
      balanceHistory(db, userId, range, tz, balanceP),
      monthlyComparison(db, userId, tz),
      listBudgets(db, userId, tz),
      listGoals(db, userId),
      listSubscriptions(db, userId, tz),
      listTransactions(db, userId, { page: 1, pageSize: 8, sort: "occurred_at", order: "desc" }),
      listDebts(db, userId, tz),
    ]);
  // "Budget remaining" = the overall budget if one exists, otherwise the sum of category budgets
  const current = budgets.filter(
    (b) => b.periodFrom <= toLocalDate(Date.now(), tz) && toLocalDate(Date.now(), tz) <= b.periodTo,
  );
  const overall = current.find((b) => !b.categoryId);
  const budgetRemaining = overall
    ? overall.remaining
    : current.length
      ? current.reduce((n, b) => n + b.remaining, 0)
      : null;
  return {
    range: { from: range.from, to: range.to },
    totals: {
      balance,
      monthIncome: monthSum.income,
      monthExpense: monthSum.expense,
      monthNet: monthSum.net,
      // Savings are an earmark of existing money and are NOT added to the balance.
      saved: goals.reduce((n, g) => n + g.savedAmount, 0),
      budgetRemaining,
      // The debt book is kept apart from wallets: shown next to the balance, never added to it.
      ...debtTotals(debts),
    },
    rangeSummary: rangeSum,
    series,
    categories,
    balanceHistory: history,
    monthlyComparison: comparison,
    budgets,
    goals: goals.filter((g) => g.status === "active"),
    upcoming: subs.filter((s) => s.status === "active" && s.daysUntilDue <= 30),
    recent: recent.items,
  };
}
