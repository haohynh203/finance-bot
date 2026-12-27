import { formatVnd } from "@finance/shared";
import { Check, Copy, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, Card, Empty, ErrorState, Progress, Skeleton } from "../components/ui";
import { EntityForm, type FieldDef } from "../features/EntityForm";
import { useConfirm } from "../hooks/confirm";
import { useAction, useApi } from "../hooks/data";
import { useToast } from "../hooks/toast";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import type { DebtDto } from "../lib/types";

function dueText(d: DebtDto) {
  if (d.daysUntilDue === null || !d.dueDate) return null;
  if (d.daysUntilDue < 0) return { text: `Quá hạn ${-d.daysUntilDue} ngày`, warn: true };
  if (d.daysUntilDue === 0) return { text: "Hạn hôm nay", warn: true };
  return { text: `Hạn ${formatDate(d.dueDate)}`, warn: false };
}

function DebtCard({ d, onPay }: { d: DebtDto; onPay: (d: DebtDto) => void }) {
  const confirm = useConfirm();
  const toast = useToast();
  const payAll = useAction(() => api(`/debts/${d.id}/pay`, "POST", {}), "Đã ghi nhận");
  const remove = useAction(() => api(`/debts/${d.id}`, "DELETE"), "Đã xóa khoản nợ");
  const due = dueText(d);
  const copyReminder = async () => {
    const duePart = d.dueDate ? ` (hạn ${formatDate(d.dueDate)})` : "";
    const msg = `Nhắc nhẹ nhé ${d.person}, khoản ${formatVnd(d.remaining)}${duePart} khi nào tiện bạn chuyển giúp mình nha. Cảm ơn!`;
    try {
      await navigator.clipboard.writeText(msg);
      toast("Đã sao chép lời nhắc nợ", "ok");
    } catch {
      toast("Không thể sao chép tự động", "error");
    }
  };
  return (
    <li className="py-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate font-medium">{d.person}</span>
        <span className="font-semibold tabular-nums">{formatVnd(d.remaining)}</span>
      </div>
      <div className="mt-0.5 flex justify-between gap-2 text-xs text-muted">
        <span className={due?.warn ? "font-semibold text-warn" : undefined}>{due?.text ?? "Không hẹn ngày"}</span>
        {d.paid > 0 && (
          <span className="tabular-nums">
            đã trả {formatVnd(d.paid)} / {formatVnd(d.amount)}
          </span>
        )}
      </div>
      {d.paid > 0 && (
        <div className="mt-2">
          <Progress percent={d.percent} />
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1">
        <Button
          disabled={payAll.isPending}
          onClick={async () => {
            const what = d.direction === "lent" ? `${d.person} đã trả hết` : `Bạn đã trả hết cho ${d.person}`;
            if (await confirm(`${what} ${formatVnd(d.remaining)}?`, "Ghi nhận")) payAll.mutate(undefined);
          }}
        >
          <Check size={14} />
          Trả hết
        </Button>
        <Button variant="outline" onClick={() => onPay(d)}>
          Trả một phần
        </Button>
        {d.direction === "lent" && (
          <Button variant="ghost" aria-label="Sao chép nhắc nợ" onClick={copyReminder}>
            <Copy size={15} />
            Nhắc nợ
          </Button>
        )}
        <Button
          variant="ghost"
          aria-label="Xóa khoản nợ"
          onClick={async () => {
            if (await confirm(`Xóa khoản nợ với ${d.person}?`, "Xóa")) remove.mutate(undefined);
          }}
        >
          <Trash2 size={16} />
        </Button>
      </div>
    </li>
  );
}

export default function Debts() {
  const q = useApi<DebtDto[]>("/debts");
  const [form, setForm] = useState<"new" | DebtDto | null>(null);
  const createFields: FieldDef[] = [
    {
      name: "direction",
      label: "Loại",
      type: "select",
      options: [
        ["lent", "Mình cho mượn (họ nợ mình)"],
        ["borrowed", "Mình đi mượn (mình nợ họ)"],
      ],
    },
    { name: "person", label: "Người", type: "text", required: true },
    { name: "amount", label: "Số tiền", type: "money", required: true },
    { name: "dueDate", label: "Hạn trả (không bắt buộc)", type: "date" },
    { name: "note", label: "Ghi chú", type: "text" },
  ];
  const payFields: FieldDef[] = [{ name: "amount", label: "Số tiền trả lần này", type: "money", required: true }];
  const list = q.data ?? [];
  const lent = list.filter((d) => d.direction === "lent");
  const borrowed = list.filter((d) => d.direction === "borrowed");
  const sum = (xs: DebtDto[]) => xs.reduce((s, d) => s + d.remaining, 0);
  const byPerson = (() => {
    const map = new Map<string, { name: string; net: number; count: number }>();
    for (const d of list) {
      const k = d.person.trim().toLowerCase();
      const signed = d.direction === "lent" ? d.remaining : -d.remaining;
      const cur = map.get(k);
      if (cur) {
        cur.net += signed;
        cur.count++;
      } else map.set(k, { name: d.person, net: signed, count: 1 });
    }
    return [...map.values()].filter((p) => p.count >= 2).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
  })();
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Sổ nợ</h1>
        <Button onClick={() => setForm("new")}>
          <Plus size={16} />
          Thêm
        </Button>
      </div>
      {q.isLoading ? (
        <Skeleton />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : !list.length ? (
        <Empty text="Không có khoản nợ nào. Nhắn bot “cho Nam mượn 500k” hoặc bấm Thêm." />
      ) : (
        <div className="space-y-4">
          {byPerson.length > 0 && (
            <Card title="Tổng hợp theo người">
              <ul className="divide-y divide-border text-sm">
                {byPerson.map((p) => (
                  <li key={p.name} className="flex items-center justify-between gap-2 py-1.5">
                    <span>
                      {p.name} <span className="text-xs text-muted">· {p.count} khoản</span>
                    </span>
                    <span className="font-medium tabular-nums">
                      {p.net > 0 ? `Nợ bạn ${formatVnd(p.net)}` : p.net < 0 ? `Bạn nợ ${formatVnd(-p.net)}` : "Hòa"}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <Card title={`Người khác nợ bạn · ${formatVnd(sum(lent))}`}>
              {lent.length ? (
                <ul className="divide-y divide-border">
                  {lent.map((d) => (
                    <DebtCard key={d.id} d={d} onPay={setForm} />
                  ))}
                </ul>
              ) : (
                <Empty text="Không ai nợ bạn." />
              )}
            </Card>
            <Card title={`Bạn đang nợ · ${formatVnd(sum(borrowed))}`}>
              {borrowed.length ? (
                <ul className="divide-y divide-border">
                  {borrowed.map((d) => (
                    <DebtCard key={d.id} d={d} onPay={setForm} />
                  ))}
                </ul>
              ) : (
                <Empty text="Bạn không nợ ai." />
              )}
            </Card>
          </div>
        </div>
      )}
      <p className="text-xs text-muted">
        Sổ nợ ghi riêng, không làm đổi số dư ví. Nếu tiền đi qua ngân hàng, giao dịch từ thông báo sẽ được gắn vào khoản
        nợ (tự động khi trùng số tiền, hoặc bấm 🤝 trong bot) để không bị tính là thu hay chi.
      </p>
      {form === "new" && (
        <EntityForm
          title="Thêm khoản nợ"
          onClose={() => setForm(null)}
          fields={createFields}
          initial={{ direction: "lent", person: "", amount: "", dueDate: "", note: "" }}
          submit={(p) => api("/debts", "POST", p)}
        />
      )}
      {form && form !== "new" && (
        <EntityForm
          title={form.direction === "lent" ? `${form.person} trả bạn` : `Bạn trả ${form.person}`}
          onClose={() => setForm(null)}
          fields={payFields}
          initial={{ amount: "" }}
          submit={(p) => api(`/debts/${form.id}/pay`, "POST", p)}
        />
      )}
    </div>
  );
}
