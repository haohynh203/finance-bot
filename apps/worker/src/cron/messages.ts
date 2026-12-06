import { formatVnd } from "@finance/shared";
import type { BudgetAlert } from "../services/budgets";
import type { FullReport } from "../services/reports";

export function budgetAlertMessage(a: BudgetAlert) {
  const icon = a.threshold >= 100 ? "🚨 " : a.threshold >= 80 ? "⚠️ " : "";
  return {
    title: `${icon}Ngân sách “${a.budget.name}” đã đạt ${a.threshold}%`,
    body: `Đã chi ${formatVnd(a.budget.spent)} / ${formatVnd(a.budget.amount)} (${a.budget.percent}%).\nCòn lại: ${formatVnd(a.budget.remaining)}.`,
    dedupeKey: `budget:${a.budget.id}:${a.budget.periodKey}:${a.threshold}`,
  };
}

export function reportText(r: FullReport): string {
  const day = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  const change = (v: number | null) =>
    v === null ? "" : `  (${v > 0 ? "▲" : v < 0 ? "▼" : ""}${Math.abs(v)}% so với kỳ trước)`;
  const spending = r.topCategories.filter((c) => c.total > 0).slice(0, 5);
  const share = (total: number) => Math.round((total * 100) / Math.max(1, r.summary.expense));
  const top = spending.map((c, i) => `${i + 1}. ${c.name}: ${formatVnd(c.total)} (${share(c.total)}%)`).join("\n");
  return [
    r.range.to === r.range.from ? day(r.range.from) : `${day(r.range.from)} – ${day(r.range.to)}`,
    "",
    `🟢 Thu: ${formatVnd(r.summary.income)}${change(r.change.income)}`,
    `🔴 Chi: ${formatVnd(r.summary.expense)}${change(r.change.expense)}`,
    `Dòng tiền ròng: ${formatVnd(r.summary.net, { sign: true })}`,
    `Chi trung bình mỗi ngày: ${formatVnd(r.avgDailyExpense)}`,
    "",
    top ? `Chi nhiều nhất:\n${top}` : "Chưa có khoản chi nào trong kỳ.",
  ].join("\n");
}
