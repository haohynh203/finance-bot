import { formatVnd } from "@finance/shared";
import { Link } from "react-router-dom";
import type { WalletDto } from "../lib/types";
import { Badge } from "../components/Icon";

export interface Totals {
  balance: number;
  monthIncome: number;
  monthExpense: number;
  monthNet: number;
  saved: number;
  budgetRemaining: number | null;
  owedToMe: number;
  iOwe: number;
}

function Flow({ label, value, max, color }: { label: string; value: number; max: number; color: string }) {
  return (
    <div className="grid grid-cols-[2.5rem_1fr] items-center gap-x-3 sm:grid-cols-[2.5rem_1fr_9rem]">
      <span className="text-sm text-statement-muted">{label}</span>
      <div className="h-2.5 overflow-hidden rounded-full bg-white/10" aria-hidden>
        <div className="h-full rounded-full" style={{ width: `${(value * 100) / max}%`, background: color }} />
      </div>
      <span className="col-start-2 text-sm font-semibold tabular-nums sm:col-start-3 sm:text-right">
        {formatVnd(value)}
      </span>
    </div>
  );
}

/** The month at a glance, laid out like a bank statement: balance, then money in against money out. */
export function Statement({ totals }: { totals: Totals }) {
  const max = Math.max(totals.monthIncome, totals.monthExpense, 1);
  const lines: Array<[string, string, string]> = [
    ["Còn lại trong tháng", formatVnd(totals.monthNet, { sign: true }), ""],
    ["Ngân sách còn lại", totals.budgetRemaining === null ? "Chưa đặt" : formatVnd(totals.budgetRemaining), "/budgets"],
    ["Đã để dành (nằm trong số dư)", formatVnd(totals.saved), "/savings"],
  ];
  // only when there is something in the debt book; it is never part of the balance
  if (totals.owedToMe) lines.push(["Người khác nợ bạn", formatVnd(totals.owedToMe), "/debts"]);
  if (totals.iOwe) lines.push(["Bạn đang nợ", formatVnd(totals.iOwe), "/debts"]);
  return (
    <section
      aria-label="Tóm tắt tài chính"
      className="grid gap-6 rounded-3xl bg-statement p-5 text-statement-fg sm:p-7 lg:grid-cols-[1.5fr_1fr]"
    >
      <div>
        <p className="text-sm text-statement-muted">Tổng số dư</p>
        <p className="mt-1 break-words text-4xl font-bold tracking-tight tabular-nums sm:text-5xl">
          {formatVnd(totals.balance)}
        </p>
        <div className="mt-6 space-y-3">
          <p className="text-sm font-medium">Thu và chi tháng này</p>
          <Flow label="Thu" value={totals.monthIncome} max={max} color="var(--statement-in)" />
          <Flow label="Chi" value={totals.monthExpense} max={max} color="var(--statement-out)" />
        </div>
      </div>
      <dl className="divide-y divide-white/15 self-end border-t border-white/15 lg:border-t-0">
        {lines.map(([label, value, to]) => (
          <div key={label} className="flex flex-wrap items-baseline justify-between gap-2 py-3">
            <dt className="text-sm text-statement-muted">
              {to ? (
                <Link to={to} className="underline-offset-4 hover:underline">
                  {label}
                </Link>
              ) : (
                label
              )}
            </dt>
            <dd className="font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function WalletStrip({ wallets }: { wallets: WalletDto[] }) {
  return (
    <ul
      aria-label="Số dư từng ví"
      className="scroll-quiet -mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 sm:mx-0 sm:px-0"
    >
      {wallets.map((w) => (
        <li key={w.id} className="min-w-44 shrink-0 snap-start">
          <Link
            to={`/transactions?walletId=${w.id}`}
            className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3 hover:border-primary"
          >
            <Badge icon={w.icon} color={w.color} />
            <span className="min-w-0">
              <span className="block truncate text-xs text-muted">{w.name}</span>
              <span className={`block text-sm font-semibold tabular-nums ${w.balance < 0 ? "text-expense" : ""}`}>
                {formatVnd(w.balance)}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
