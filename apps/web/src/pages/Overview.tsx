import { formatVnd } from "@finance/shared";
import { Link } from "react-router-dom";
import { Card, Empty, ErrorState, Progress, Skeleton } from "../components/ui";
import { BalanceChart, CashflowChart, CategoryChart } from "../features/LazyCharts";
import { usePeriodQuery } from "../features/PeriodPicker";
import { Ledger } from "../features/Ledger";
import { Statement, WalletStrip, type Totals } from "../features/Statement";
import { useApi, useSettings, useWallets } from "../hooks/data";
import { formatDate } from "../lib/format";
import type { BudgetStatus, CategoryStat, GoalDto, SeriesPoint, SubDto, TxDto } from "../lib/types";

interface Dashboard {
  totals: Totals;
  series: { points: SeriesPoint[] };
  categories: CategoryStat[];
  balanceHistory: Array<{ date: string; balance: number }>;
  monthlyComparison: SeriesPoint[];
  budgets: BudgetStatus[];
  goals: GoalDto[];
  upcoming: SubDto[];
  recent: TxDto[];
}

export default function Overview() {
  const q = useApi<Dashboard>(`/dashboard?${usePeriodQuery()}`);
  const tz = useSettings().data?.timezone ?? "Asia/Ho_Chi_Minh";
  const wallets = useWallets();
  if (q.isLoading) return <Skeleton rows={6} />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const d = q.data;
  const more = (to: string) => (
    <Link className="text-sm font-medium text-primary hover:underline" to={to}>
      Xem tất cả
    </Link>
  );
  return (
    <div className="space-y-4">
      <h1 className="sr-only">Tổng quan</h1>
      <Statement totals={d.totals} />
      {!!wallets.data?.length && <WalletStrip wallets={wallets.data} />}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Giao dịch gần đây" className="lg:col-span-2 lg:row-span-2" action={more("/transactions")}>
          {d.recent.length ? (
            <Ledger items={d.recent} tz={tz} />
          ) : (
            <Empty text="Chưa có giao dịch. Bấm Thêm, hoặc nhắn bot “cà phê 25k”." />
          )}
        </Card>
        <Card title="Sắp đến hạn" action={more("/subscriptions")}>
          {d.upcoming.length ? (
            <ul className="divide-y divide-border">
              {d.upcoming.slice(0, 4).map((s) => (
                <li key={s.id} className="flex justify-between gap-2 py-2.5 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{s.name}</span>
                    <span className={`text-xs ${s.daysUntilDue <= 0 ? "font-semibold text-warn" : "text-muted"}`}>
                      {s.daysUntilDue < 0 ? "Quá hạn" : s.daysUntilDue === 0 ? "Hôm nay" : formatDate(s.nextDueDate)}
                    </span>
                  </span>
                  <span className="font-semibold tabular-nums">{formatVnd(s.amount)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty text="30 ngày tới không có khoản nào đến hạn." />
          )}
        </Card>
        <Card title="Ngân sách" action={more("/budgets")}>
          {d.budgets.length ? (
            <ul className="space-y-4">
              {d.budgets.slice(0, 4).map((b) => (
                <li key={b.id}>
                  <div className="mb-1.5 flex justify-between gap-2 text-sm">
                    <span className="truncate">{b.name}</span>
                    <span className="tabular-nums text-muted">{b.percent}%</span>
                  </div>
                  <Progress percent={b.percent} />
                </li>
              ))}
            </ul>
          ) : (
            <Empty text="Đặt ngân sách để được cảnh báo khi sắp chi quá." />
          )}
        </Card>
        <Card title="Thu và chi theo thời gian" className="lg:col-span-2">
          <CashflowChart data={d.series.points} />
        </Card>
        <Card title="Tiền đi đâu">
          <CategoryChart data={d.categories} />
        </Card>
        <Card title="Biến động số dư" className="lg:col-span-2">
          <BalanceChart data={d.balanceHistory} />
        </Card>
        <Card title="Mục tiêu tiết kiệm" action={more("/savings")}>
          {d.goals.length ? (
            <ul className="space-y-4">
              {d.goals.slice(0, 4).map((g) => (
                <li key={g.id}>
                  <div className="mb-1.5 flex justify-between gap-2 text-sm">
                    <span className="truncate">{g.name}</span>
                    <span className="tabular-nums text-muted">{g.percent}%</span>
                  </div>
                  <Progress percent={g.percent} color={g.color} />
                </li>
              ))}
            </ul>
          ) : (
            <Empty text="Chưa có mục tiêu." />
          )}
        </Card>
        <Card title="So sánh 6 tháng gần nhất" className="lg:col-span-3">
          <CashflowChart data={d.monthlyComparison} />
        </Card>
      </div>
    </div>
  );
}
