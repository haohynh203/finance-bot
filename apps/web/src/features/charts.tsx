import { formatCompactVnd, formatVnd } from "@finance/shared";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Empty } from "../components/ui";
import type { CategoryStat, SeriesPoint } from "../lib/types";

const label = (d: string) => (d.length === 7 ? `T${Number(d.slice(5))}` : `${d.slice(8)}/${d.slice(5, 7)}`);
const axis = { tick: { fill: "var(--muted)", fontSize: 11 }, tickLine: false, axisLine: false } as const;
const tooltip = (
  <Tooltip
    formatter={(v) => formatVnd(Number(v))}
    labelFormatter={(l) => label(String(l))}
    contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
  />
);

export function CashflowChart({ data }: { data: SeriesPoint[] }) {
  if (!data.some((d) => d.income || d.expense)) return <Empty text="Chưa có thu chi trong kỳ này." />;
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data}>
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis dataKey="date" tickFormatter={label} {...axis} minTickGap={16} />
        <YAxis tickFormatter={formatCompactVnd} width={48} {...axis} />
        {tooltip}
        <Legend />
        <Bar dataKey="income" name="Thu" fill="var(--income)" radius={[3, 3, 0, 0]} />
        <Bar dataKey="expense" name="Chi" fill="var(--expense)" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function CategoryChart({ data }: { data: CategoryStat[] }) {
  const rows = data.filter((d) => d.total > 0);
  if (!rows.length) return <Empty text="Chưa có khoản chi nào." />;
  const sum = rows.reduce((n, r) => n + r.total, 0);
  return (
    <div className="space-y-3">
      <ResponsiveContainer width="100%" height={200}>
        <PieChart>
          <Pie data={rows} dataKey="total" nameKey="name" innerRadius={55} outerRadius={85} paddingAngle={2}>
            {rows.map((r) => (
              <Cell key={r.categoryId ?? r.name} fill={r.color} stroke="none" />
            ))}
          </Pie>
          {tooltip}
        </PieChart>
      </ResponsiveContainer>
      <ul className="space-y-1 text-sm">
        {rows.slice(0, 7).map((r) => (
          <li key={r.categoryId ?? r.name} className="flex items-center gap-2">
            <span className="size-2.5 rounded-full" style={{ background: r.color }} />
            <span className="flex-1 truncate">{r.name}</span>
            <span className="tabular-nums">
              {formatCompactVnd(r.total)} · {Math.round((r.total * 100) / sum)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BalanceChart({ data }: { data: Array<{ date: string; balance: number }> }) {
  if (!data.length) return <Empty text="Chưa có dữ liệu số dư." />;
  return (
    <ResponsiveContainer width="100%" height={220}>
      <AreaChart data={data}>
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis dataKey="date" tickFormatter={label} {...axis} minTickGap={16} />
        <YAxis tickFormatter={formatCompactVnd} width={48} {...axis} />
        {tooltip}
        <Area
          dataKey="balance"
          name="Số dư"
          stroke="var(--primary)"
          fill="var(--primary)"
          fillOpacity={0.12}
          strokeWidth={2}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
