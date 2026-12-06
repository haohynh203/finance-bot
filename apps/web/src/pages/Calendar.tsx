import { addDays, addMonths, formatCompactVnd, formatVnd, toLocalDate, weekdayOf } from "@finance/shared";
import {
  AlarmClock,
  ArrowDownCircle,
  ArrowLeftRight,
  ArrowUpCircle,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  PiggyBank,
  RotateCcw,
  Scale,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { Button, Card, cx, Empty, ErrorState, Skeleton } from "../components/ui";
import { useApi, useSettings } from "../hooks/data";
import { formatDate } from "../lib/format";
import type { CalendarEvent } from "../lib/types";

const KIND: Record<CalendarEvent["kind"], { label: string; icon: LucideIcon; color: string }> = {
  income: { label: "Thu nhập", icon: ArrowDownCircle, color: "#16a34a" },
  expense: { label: "Chi tiêu", icon: ArrowUpCircle, color: "#e11d48" },
  transfer: { label: "Chuyển tiền", icon: ArrowLeftRight, color: "#64748b" },
  adjustment: { label: "Điều chỉnh", icon: Scale, color: "#64748b" },
  refund: { label: "Hoàn tiền", icon: RotateCcw, color: "#0891b2" },
  subscription_due: { label: "Dịch vụ đến hạn", icon: AlarmClock, color: "#ea580c" },
  subscription_upcoming: { label: "Khoản sắp thanh toán", icon: CalendarClock, color: "#ca8a04" },
  goal_deadline: { label: "Hạn mục tiêu tiết kiệm", icon: PiggyBank, color: "#7c3aed" },
};
type Mode = "day" | "week" | "month";

export default function Calendar() {
  const tz = useSettings().data?.timezone ?? "Asia/Ho_Chi_Minh";
  const today = toLocalDate(Date.now(), tz);
  const [mode, setMode] = useState<Mode>("month");
  const [selected, setSelected] = useState(today);
  const monday = (d: string) => addDays(d, -((weekdayOf(d) + 6) % 7));
  const monthStart = selected.slice(0, 8) + "01";
  const from = mode === "day" ? selected : mode === "week" ? monday(selected) : monday(monthStart);
  const to =
    mode === "day"
      ? selected
      : mode === "week"
        ? addDays(from, 6)
        : addDays(monday(addDays(addMonths(monthStart, 1), -1)), 6);
  const q = useApi<{ events: CalendarEvent[]; truncated: boolean }>(`/calendar?from=${from}&to=${to}`);
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const move = (n: number) =>
    setSelected(mode === "month" ? addMonths(selected, n) : addDays(selected, mode === "week" ? 7 * n : n));
  const dayEvents = q.data?.events.filter((e) => e.date === selected) ?? [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">
          {mode === "month" ? `Tháng ${selected.slice(5, 7)}/${selected.slice(0, 4)}` : formatDate(selected)}
        </h1>
        <div className="flex flex-wrap gap-1">
          {(["day", "week", "month"] as Mode[]).map((m) => (
            <Button
              key={m}
              variant={mode === m ? "primary" : "outline"}
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
            >
              {{ day: "Ngày", week: "Tuần", month: "Tháng" }[m]}
            </Button>
          ))}
          <Button variant="outline" aria-label="Trước" onClick={() => move(-1)}>
            <ChevronLeft size={16} />
          </Button>
          <Button variant="outline" onClick={() => setSelected(today)}>
            Nay
          </Button>
          <Button variant="outline" aria-label="Sau" onClick={() => move(1)}>
            <ChevronRight size={16} />
          </Button>
        </div>
      </div>
      {q.isLoading ? (
        <Skeleton rows={5} />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : (
        <>
          {q.data?.truncated && (
            <p className="text-sm text-expense">Quá nhiều giao dịch, lịch chỉ hiển thị 1000 mục đầu.</p>
          )}
          {mode !== "day" && (
            <div className="grid grid-cols-[repeat(7,minmax(0,1fr))] gap-1">
              {["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((d) => (
                <div key={d} className="text-center text-xs text-muted">
                  {d}
                </div>
              ))}
              {days.map((d) => {
                const ev = q.data!.events.filter((e) => e.date === d);
                const net = ev.reduce(
                  (n, e) =>
                    n +
                    (e.kind === "income" || e.kind === "refund" ? e.amount! : e.kind === "expense" ? -e.amount! : 0),
                  0,
                );
                return (
                  <button
                    key={d}
                    onClick={() => setSelected(d)}
                    aria-label={`${formatDate(d)}, ${ev.length} sự kiện`}
                    aria-pressed={d === selected}
                    className={cx(
                      "flex min-h-16 min-w-0 flex-col items-center overflow-hidden rounded-lg border bg-card px-0 py-1 text-xs sm:px-1",
                      d === selected ? "border-primary ring-1 ring-primary" : "border-border",
                      mode === "month" && d.slice(0, 7) !== selected.slice(0, 7) && "opacity-40",
                    )}
                  >
                    <span className={d === today ? "font-bold text-primary" : ""}>{Number(d.slice(8))}</span>
                    <span className="flex flex-wrap justify-center gap-0.5">
                      {[...new Set(ev.map((e) => e.kind))].slice(0, 3).map((k) => {
                        const I = KIND[k].icon;
                        return <I key={k} size={12} color={KIND[k].color} />;
                      })}
                    </span>
                    {net !== 0 && (
                      <span
                        className={`whitespace-nowrap text-[9px] sm:text-[10px] ${net > 0 ? "text-income" : "text-expense"}`}
                      >
                        {formatCompactVnd(net)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <Card title={`Ngày ${formatDate(selected)}`}>
            {!dayEvents.length ? (
              <Empty text="Không có sự kiện." />
            ) : (
              <ul className="divide-y divide-border">
                {dayEvents.map((e, i) => {
                  const K = KIND[e.kind];
                  return (
                    <li key={`${e.refId}-${i}`} className="flex items-center gap-3 py-2 text-sm">
                      <K.icon size={18} color={K.color} />
                      <span className="flex-1">
                        {e.title}
                        <span className="block text-xs text-muted">{K.label}</span>
                      </span>
                      {e.amount !== null && <span>{formatVnd(e.amount)}</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <ul className="flex flex-wrap gap-3 text-xs text-muted">
            {Object.values(KIND).map((k) => (
              <li key={k.label} className="flex items-center gap-1">
                <k.icon size={12} color={k.color} />
                {k.label}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
