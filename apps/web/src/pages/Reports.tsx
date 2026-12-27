import { formatVnd } from "@finance/shared";
import { Download } from "lucide-react";
import { Button, Card, Empty, ErrorState, Progress, Skeleton } from "../components/ui";
import { CashflowChart, CategoryChart } from "../features/LazyCharts";
import { usePeriodQuery } from "../features/PeriodPicker";
import { useAction, useApi } from "../hooks/data";
import { download } from "../lib/api";
import { formatDate } from "../lib/format";
import type { BudgetStatus, FullReport, GoalDto, SeriesPoint, SubDto, TagStat } from "../lib/types";

type Report = FullReport & {
  series: { points: SeriesPoint[] };
  tags: TagStat[];
  budgets: BudgetStatus[];
  subscriptions: SubDto[];
  goals: GoalDto[];
};

export default function Reports() {
  const period = usePeriodQuery();
  const q = useApi<Report>(`/reports?${period}`);
  const dl = useAction(({ path, name }: { path: string; name: string }) => download(path, name));
  if (q.isLoading) return <Skeleton rows={6} />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const r = q.data;
  const change = (v: number | null) =>
    v === null ? "Kỳ trước chưa có dữ liệu" : `${v > 0 ? "+" : ""}${v}% so với kỳ trước`;
  const stats: Array<[string, number, string]> = [
    ["Tổng thu", r.summary.income, change(r.change.income)],
    ["Tổng chi", r.summary.expense, change(r.change.expense)],
    ["Dòng tiền ròng", r.summary.net, `Kỳ trước: ${formatVnd(r.previous.net)}`],
    ["Chi trung bình/ngày", r.avgDailyExpense, ""],
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">
          Báo cáo {formatDate(r.range.from)} – {formatDate(r.range.to)}
        </h1>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() =>
              dl.mutate({
                path: `/export/transactions.csv?from=${r.range.from}&to=${r.range.to}`,
                name: `finance-${r.range.from}_${r.range.to}.csv`,
              })
            }
          >
            <Download size={16} />
            CSV
          </Button>
          <Button
            variant="outline"
            onClick={() => dl.mutate({ path: "/export/backup.json", name: "finance-backup.json" })}
          >
            <Download size={16} />
            Backup JSON
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map(([l, v, s]) => (
          <Card key={l}>
            <p className="text-xs text-muted">{l}</p>
            <p className="mt-1 text-lg font-semibold">{formatVnd(v)}</p>
            <p className="text-xs text-muted">{s}</p>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Thu và chi">
          <CashflowChart data={r.series.points} />
        </Card>
        <Card title="Danh mục chi nhiều nhất">
          <CategoryChart data={r.topCategories} />
          {r.topCategories.length > 0 && (
            <ul className="mt-3 divide-y divide-border text-sm">
              {r.topCategories.map((c) => {
                const delta =
                  c.change === null || c.change === undefined
                    ? c.previousTotal
                      ? ""
                      : "mới"
                    : `${c.change > 0 ? "+" : ""}${c.change}%`;
                return (
                  <li key={c.categoryId ?? "none"} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: c.color }} />
                      <span className="truncate">{c.name}</span>
                    </span>
                    <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
                      <span>{formatVnd(c.total)}</span>
                      {delta && (
                        <span
                          className={
                            c.change && c.change > 0
                              ? "text-xs text-danger"
                              : c.change && c.change < 0
                                ? "text-xs text-ok"
                                : "text-xs text-muted"
                          }
                        >
                          {delta}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <Card title="Thẻ / Sự kiện">
          {r.tags.length ? (
            <ul className="divide-y divide-border">
              {r.tags.map((t) => (
                <li key={t.tag} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <span className="min-w-0 truncate">
                    #{t.tag} <span className="text-xs text-muted">· {t.count} GD</span>
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {t.expense > 0 ? `-${formatVnd(t.expense)}` : ""}
                    {t.expense > 0 && t.income > 0 ? " / " : ""}
                    {t.income > 0 ? `+${formatVnd(t.income)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty text="Chưa có giao dịch gắn thẻ trong kỳ này. Thêm thẻ khi ghi chi cho chuyến đi hoặc sự kiện." />
          )}
        </Card>
        <Card title="Ngân sách (kỳ hiện tại)">
          {r.budgets.length ? (
            <ul className="space-y-3">
              {r.budgets.map((b) => (
                <li key={b.id}>
                  <div className="mb-1 flex justify-between text-sm">
                    <span>{b.name}</span>
                    <span>
                      {formatVnd(b.spent)} / {formatVnd(b.amount)}
                    </span>
                  </div>
                  <Progress percent={b.percent} />
                </li>
              ))}
            </ul>
          ) : (
            <Empty text="Chưa có ngân sách." />
          )}
        </Card>
        <Card title="Mục tiêu tiết kiệm">
          {r.goals.length ? (
            <ul className="space-y-3">
              {r.goals.map((g) => (
                <li key={g.id}>
                  <div className="mb-1 flex justify-between text-sm">
                    <span>{g.name}</span>
                    <span>{g.percent}%</span>
                  </div>
                  <Progress percent={g.percent} color={g.color} />
                </li>
              ))}
            </ul>
          ) : (
            <Empty text="Chưa có mục tiêu." />
          )}
        </Card>
        <Card title="Thanh toán định kỳ">
          {r.subscriptions.length ? (
            <ul className="divide-y divide-border">
              {r.subscriptions.map((s) => (
                <li key={s.id} className="flex justify-between py-2 text-sm">
                  <span>
                    {s.name} · {formatDate(s.nextDueDate)}
                  </span>
                  <span>{formatVnd(s.amount)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty text="Chưa có dịch vụ." />
          )}
        </Card>
      </div>
    </div>
  );
}
