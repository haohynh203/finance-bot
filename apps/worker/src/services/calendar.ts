import { toLocalDate, type DateRange } from "@finance/shared";
import type { Db } from "../database/db";
import { listTransactions } from "./ledger";
import { listGoals } from "./savings";
import { listSubscriptions, nextDueDate } from "./subscriptions";

export interface CalendarEvent {
  date: string;
  kind:
    | "income"
    | "expense"
    | "transfer"
    | "adjustment"
    | "refund"
    | "subscription_due"
    | "subscription_upcoming"
    | "goal_deadline";
  title: string;
  amount: number | null;
  refId: string;
}

export const CALENDAR_TX_LIMIT = 1000;

export async function calendarEvents(
  db: Db,
  userId: string,
  tz: string,
  range: DateRange,
): Promise<{ events: CalendarEvent[]; truncated: boolean }> {
  const [txs, subs, goals] = await Promise.all([
    listTransactions(db, userId, {
      page: 1,
      pageSize: CALENDAR_TX_LIMIT,
      start: range.start,
      end: range.end,
      sort: "occurred_at",
      order: "asc",
    }),
    listSubscriptions(db, userId, tz),
    listGoals(db, userId),
  ]);
  const today = toLocalDate(Date.now(), tz);
  const events: CalendarEvent[] = txs.items.map((t) => ({
    date: toLocalDate(t.occurredAt, tz),
    kind: t.type,
    title: t.title || t.categoryName || t.type,
    amount: t.amount,
    refId: t.id,
  }));
  for (const s of subs) {
    if (s.status !== "active") continue;
    let due = s.nextDueDate;
    for (let i = 0; i < 60 && due <= range.to; i++) {
      if (due >= range.from)
        events.push({
          date: due,
          kind: due <= today ? "subscription_due" : "subscription_upcoming",
          title: s.name,
          amount: s.amount,
          refId: s.id,
        });
      due = nextDueDate(due, s.cycle, s.customDays, s.anchorDay);
    }
  }
  for (const g of goals)
    if (g.deadline && g.deadline >= range.from && g.deadline <= range.to)
      events.push({ date: g.deadline, kind: "goal_deadline", title: g.name, amount: g.targetAmount, refId: g.id });
  return { events: events.sort((a, b) => a.date.localeCompare(b.date)), truncated: txs.total > txs.items.length };
}
