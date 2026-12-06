import { addDays, formatVnd, toLocalDate } from "@finance/shared";
import type { ReactNode } from "react";
import { formatDate } from "../lib/format";
import type { TxDto } from "../lib/types";
import { TransactionRow } from "./TransactionRow";

const WEEKDAYS = ["Chủ nhật", "Thứ hai", "Thứ ba", "Thứ tư", "Thứ năm", "Thứ sáu", "Thứ bảy"];

function dayHeading(day: string, today: string) {
  if (day === today) return "Hôm nay";
  if (day === addDays(today, -1)) return "Hôm qua";
  return `${WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]}, ${formatDate(day)}`;
}

/** Income minus spending of the rows shown; transfers and adjustments are not cash flow. */
function dayNet(items: TxDto[]) {
  return items.reduce((sum, t) => {
    if (t.deletedAt) return sum;
    if (t.type === "income" || t.type === "refund") return sum + t.amount;
    return t.type === "expense" ? sum - t.amount : sum;
  }, 0);
}

/**
 * Transactions grouped by local day, like pages of a ledger.
 * `totals` is off when a day may be split across pages or the list is not sorted by date.
 */
export function Ledger({
  items,
  tz,
  totals = false,
  actions,
}: {
  items: TxDto[];
  tz: string;
  totals?: boolean;
  actions?: (t: TxDto) => ReactNode;
}) {
  const today = toLocalDate(Date.now(), tz);
  const groups: Array<{ day: string; items: TxDto[] }> = [];
  for (const t of items) {
    const day = toLocalDate(t.occurredAt, tz);
    const last = groups.at(-1);
    if (last?.day === day) last.items.push(t);
    else groups.push({ day, items: [t] });
  }
  return (
    <div className="space-y-4">
      {groups.map((g, index) => {
        const net = dayNet(g.items);
        return (
          <section key={`${g.day}-${index}`}>
            <h3 className="flex items-baseline justify-between border-b border-border pb-1.5 text-xs font-semibold text-muted">
              <span>{dayHeading(g.day, today)}</span>
              {totals && net !== 0 && <span className="tabular-nums">{formatVnd(net, { sign: true })}</span>}
            </h3>
            <ul className="divide-y divide-border">
              {g.items.map((t) => (
                <TransactionRow key={t.id} tx={t}>
                  {actions?.(t)}
                </TransactionRow>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
