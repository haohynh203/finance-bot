import { formatVnd } from "@finance/shared";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, Card, Empty, ErrorState, Progress, Select, Skeleton } from "../components/ui";
import { CashflowChart } from "../features/LazyCharts";
import { EntityForm, type FieldDef, type Payload } from "../features/EntityForm";
import { useConfirm } from "../hooks/confirm";
import { useAction, useApi, useCategories } from "../hooks/data";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import type { BudgetStatus, SeriesPoint } from "../lib/types";

const thresholds = (s: unknown) =>
  String(s ?? "")
    .split(",")
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
const common: FieldDef[] = [
  { name: "name", label: "Tên ngân sách", type: "text", required: true },
  { name: "amount", label: "Hạn mức", type: "money", required: true },
  { name: "alertThresholds", label: "Ngưỡng cảnh báo % (phân tách bằng phẩy)", type: "text" },
  { name: "alertsEnabled", label: "Gửi cảnh báo Telegram", type: "checkbox" },
];
const body = (p: Payload) => ({ ...p, alertThresholds: thresholds(p.alertThresholds) });

function Trend({ budgets }: { budgets: BudgetStatus[] }) {
  const [chosen, setChosen] = useState("");
  const budget = budgets.find((b) => b.id === chosen) ?? budgets[0]!;
  const q = useApi<SeriesPoint[]>(`/budgets/${budget.id}/series`);
  return (
    <Card
      title="Chi tiêu theo thời gian"
      action={
        <Select
          aria-label="Chọn ngân sách"
          className="!w-auto"
          value={budget.id}
          onChange={(e) => setChosen(e.target.value)}
        >
          {budgets.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
      }
    >
      {q.isLoading ? (
        <Skeleton rows={2} />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : (
        <CashflowChart data={q.data ?? []} />
      )}
    </Card>
  );
}

export default function Budgets() {
  const q = useApi<BudgetStatus[]>("/budgets");
  const categories = useCategories();
  const [form, setForm] = useState<BudgetStatus | "new" | null>(null);
  const confirm = useConfirm();
  const remove = useAction((id: string) => api(`/budgets/${id}`, "DELETE"), "Đã xóa ngân sách");
  const over = q.data?.filter((b) => b.over) ?? [];
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Ngân sách</h1>
        <Button onClick={() => setForm("new")}>
          <Plus size={16} />
          Tạo
        </Button>
      </div>
      {over.length > 0 && (
        <p role="alert" className="rounded-lg border border-border bg-card p-3 text-sm text-expense">
          Đã vượt ngân sách: {over.map((b) => b.name).join(", ")}
        </p>
      )}
      {q.isLoading ? (
        <Skeleton />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <Empty text="Chưa có ngân sách nào." />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.map((b) => (
            <Card
              key={b.id}
              title={b.name}
              action={
                <span>
                  <Button variant="ghost" aria-label="Sửa" onClick={() => setForm(b)}>
                    <Pencil size={16} />
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label="Xóa"
                    onClick={async () => {
                      if (await confirm(`Xóa ngân sách “${b.name}”?`)) remove.mutate(b.id);
                    }}
                  >
                    <Trash2 size={16} />
                  </Button>
                </span>
              }
            >
              <p className="mb-2 text-xs text-muted">
                {b.categoryName ?? "Tổng chi tiêu"} · {formatDate(b.periodFrom)} – {formatDate(b.periodTo)}
              </p>
              <Progress percent={b.percent} />
              <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
                <div>
                  <dt className="text-xs text-muted">Đã dùng</dt>
                  <dd>{formatVnd(b.spent)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Còn lại</dt>
                  <dd className={b.remaining < 0 ? "text-expense" : ""}>{formatVnd(b.remaining)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Tỷ lệ</dt>
                  <dd>{b.percent}%</dd>
                </div>
              </dl>
            </Card>
          ))}
        </div>
      )}
      {!!q.data?.length && <Trend budgets={q.data} />}
      {form === "new" && (
        <EntityForm
          title="Tạo ngân sách"
          onClose={() => setForm(null)}
          fields={[
            ...common.slice(0, 2),
            {
              name: "categoryId",
              label: "Danh mục",
              type: "select",
              options: [
                ["", "Tổng chi tiêu"],
                ...(categories.data
                  ?.filter((c) => c.kind === "expense")
                  .map((c) => [c.id, c.name] as [string, string]) ?? []),
              ],
            },
            {
              name: "period",
              label: "Kỳ",
              type: "select",
              options: [
                ["monthly", "Hằng tháng"],
                ["custom", "Khoảng thời gian"],
              ],
            },
            { name: "startDate", label: "Từ ngày", type: "date", required: true, showIf: (v) => v.period === "custom" },
            { name: "endDate", label: "Đến ngày", type: "date", required: true, showIf: (v) => v.period === "custom" },
            ...common.slice(2),
          ]}
          initial={{
            name: "",
            amount: "",
            categoryId: "",
            period: "monthly",
            alertThresholds: "50, 80, 100",
            alertsEnabled: true,
          }}
          submit={(p) => api("/budgets", "POST", body(p))}
        />
      )}
      {form && form !== "new" && (
        <EntityForm
          title="Sửa ngân sách"
          onClose={() => setForm(null)}
          fields={common}
          initial={{
            name: form.name,
            amount: String(form.amount),
            alertThresholds: form.alertThresholds.join(", "),
            alertsEnabled: form.alertsEnabled,
          }}
          submit={(p) => api(`/budgets/${form.id}`, "PATCH", body(p))}
        />
      )}
    </div>
  );
}
