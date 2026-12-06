import { BILLING_CYCLES, formatVnd, toLocalDate } from "@finance/shared";
import { Check, ExternalLink, History, Pause, Pencil, Play, Plus, SkipForward, XCircle } from "lucide-react";
import { useState } from "react";
import { Button, Card, Empty, ErrorState, Modal, Skeleton } from "../components/ui";
import { EntityForm, type FieldDef, type Payload } from "../features/EntityForm";
import { useConfirm } from "../hooks/confirm";
import { useAction, useApi, useCategories, useSettings, useWallets } from "../hooks/data";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import type { SubDto } from "../lib/types";

const CYCLE: Record<(typeof BILLING_CYCLES)[number], string> = {
  weekly: "Hằng tuần",
  monthly: "Hằng tháng",
  quarterly: "Hằng quý",
  yearly: "Hằng năm",
  custom: "Tùy chỉnh",
};
const days = (s: unknown) =>
  String(s ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 0);
const body = (p: Payload) => ({
  ...p,
  reminderDays: days(p.reminderDays),
  customDays: p.cycle === "custom" ? p.customDays : null,
});

function Payments({ sub, onClose }: { sub: SubDto; onClose: () => void }) {
  const q = useApi<Array<{ id: string; dueDate: string; status: string; amount: number }>>(
    `/subscriptions/${sub.id}/payments`,
  );
  return (
    <Modal title={`Lịch sử · ${sub.name}`} onClose={onClose}>
      {q.isLoading ? (
        <Skeleton />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : !q.data?.length ? (
        <Empty text="Chưa có kỳ nào được xử lý." />
      ) : (
        <ul className="divide-y divide-border">
          {q.data.map((p) => (
            <li key={p.id} className="flex justify-between py-2 text-sm">
              <span>{formatDate(p.dueDate)}</span>
              <span>{p.status === "paid" ? `Đã trả ${formatVnd(p.amount)}` : "Bỏ qua"}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export default function Subscriptions() {
  const q = useApi<SubDto[]>("/subscriptions");
  const wallets = useWallets();
  const categories = useCategories();
  const tz = useSettings().data?.timezone ?? "Asia/Ho_Chi_Minh";
  const [form, setForm] = useState<SubDto | "new" | null>(null);
  const [log, setLog] = useState<SubDto | null>(null);
  const confirm = useConfirm();
  const pay = useAction(
    (s: SubDto) => api(`/subscriptions/${s.id}/pay`, "POST", { dueDate: s.nextDueDate }),
    "Đã ghi nhận thanh toán",
  );
  const skip = useAction(
    (s: SubDto) => api(`/subscriptions/${s.id}/skip`, "POST", { dueDate: s.nextDueDate }),
    "Đã bỏ qua kỳ",
  );
  const status = useAction(
    ({ id, status }: { id: string; status: string }) => api(`/subscriptions/${id}`, "PATCH", { status }),
    "Đã cập nhật",
  );
  const fields: FieldDef[] = [
    { name: "name", label: "Tên dịch vụ", type: "text", required: true },
    { name: "amount", label: "Chi phí", type: "money", required: true },
    { name: "cycle", label: "Chu kỳ", type: "select", options: BILLING_CYCLES.map((c) => [c, CYCLE[c]]) },
    {
      name: "customDays",
      label: "Số ngày mỗi chu kỳ",
      type: "number",
      required: true,
      showIf: (v) => v.cycle === "custom",
    },
    { name: "nextDueDate", label: "Ngày thanh toán tiếp theo", type: "date", required: true },
    {
      name: "walletId",
      label: "Ví thanh toán",
      type: "select",
      options: [["", "— Chưa chọn —"], ...(wallets.data?.map((w) => [w.id, w.name] as [string, string]) ?? [])],
    },
    {
      name: "categoryId",
      label: "Danh mục",
      type: "select",
      options: [
        ["", "— Chưa chọn —"],
        ...(categories.data?.filter((c) => c.kind === "expense").map((c) => [c.id, c.name] as [string, string]) ?? []),
      ],
    },
    { name: "reminderDays", label: "Nhắc trước (số ngày, phẩy; 0 = đúng ngày)", type: "text" },
    { name: "manageUrl", label: "Link quản lý", type: "url" },
    { name: "note", label: "Ghi chú", type: "text" },
    { name: "autoRecord", label: "Tự động ghi chi tiêu khi đến hạn", type: "checkbox" },
  ];
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Thanh toán định kỳ</h1>
        <Button onClick={() => setForm("new")}>
          <Plus size={16} />
          Thêm
        </Button>
      </div>
      {q.isLoading ? (
        <Skeleton />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <Empty text="Chưa có dịch vụ nào (ChatGPT, VPS, Internet…)." />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.map((s) => (
            <Card key={s.id} className={s.status === "paused" ? "opacity-60" : ""}>
              <div className="flex justify-between gap-2">
                <div>
                  <p className="font-medium">{s.name}</p>
                  <p className="text-xs text-muted">
                    {CYCLE[s.cycle]} · {formatDate(s.nextDueDate)} ·{" "}
                    {s.status === "paused"
                      ? "tạm dừng"
                      : s.daysUntilDue < 0
                        ? `quá hạn ${-s.daysUntilDue} ngày`
                        : s.daysUntilDue === 0
                          ? "hôm nay"
                          : `còn ${s.daysUntilDue} ngày`}
                    {s.autoRecord ? " · tự ghi" : ""}
                  </p>
                </div>
                <p className="font-semibold">{formatVnd(s.amount)}</p>
              </div>
              <div className="mt-3 flex flex-wrap gap-1">
                {s.status === "active" && (
                  <>
                    <Button
                      disabled={pay.isPending}
                      onClick={async () => {
                        if (
                          await confirm(
                            `Ghi chi ${formatVnd(s.amount)} cho “${s.name}” kỳ ${formatDate(s.nextDueDate)}?`,
                            "Ghi nhận",
                          )
                        )
                          pay.mutate(s);
                      }}
                    >
                      <Check size={14} />
                      Đã trả
                    </Button>
                    <Button
                      variant="outline"
                      disabled={skip.isPending}
                      onClick={async () => {
                        if (await confirm(`Bỏ qua kỳ ${formatDate(s.nextDueDate)}?`, "Bỏ qua")) skip.mutate(s);
                      }}
                    >
                      <SkipForward size={14} />
                      Bỏ qua
                    </Button>
                  </>
                )}
                <Button
                  variant="ghost"
                  aria-label={s.status === "active" ? "Tạm dừng" : "Tiếp tục"}
                  onClick={() => status.mutate({ id: s.id, status: s.status === "active" ? "paused" : "active" })}
                >
                  {s.status === "active" ? <Pause size={16} /> : <Play size={16} />}
                </Button>
                <Button variant="ghost" aria-label="Lịch sử" onClick={() => setLog(s)}>
                  <History size={16} />
                </Button>
                <Button variant="ghost" aria-label="Sửa" onClick={() => setForm(s)}>
                  <Pencil size={16} />
                </Button>
                <Button
                  variant="ghost"
                  aria-label="Hủy dịch vụ"
                  onClick={async () => {
                    if (await confirm(`Hủy theo dõi “${s.name}”? Lịch sử chi tiêu được giữ lại.`, "Hủy dịch vụ"))
                      status.mutate({ id: s.id, status: "cancelled" });
                  }}
                >
                  <XCircle size={16} />
                </Button>
                {s.manageUrl && /^https?:\/\//.test(s.manageUrl) && (
                  <a
                    href={s.manageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Mở trang quản lý"
                    className="grid min-h-10 place-items-center px-3"
                  >
                    <ExternalLink size={16} />
                  </a>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
      {form === "new" && (
        <EntityForm
          title="Thêm dịch vụ"
          onClose={() => setForm(null)}
          fields={fields}
          initial={{
            name: "",
            amount: "",
            cycle: "monthly",
            nextDueDate: toLocalDate(Date.now(), tz),
            walletId: "",
            categoryId: "",
            reminderDays: "7, 3, 1, 0",
            autoRecord: false,
          }}
          submit={(p) => api("/subscriptions", "POST", body(p))}
        />
      )}
      {form && form !== "new" && (
        <EntityForm
          title="Sửa dịch vụ"
          onClose={() => setForm(null)}
          fields={fields}
          initial={{
            name: form.name,
            amount: String(form.amount),
            cycle: form.cycle,
            customDays: String(form.customDays ?? ""),
            nextDueDate: form.nextDueDate,
            walletId: form.walletId ?? "",
            categoryId: form.categoryId ?? "",
            reminderDays: form.reminderDays.join(", "),
            manageUrl: form.manageUrl ?? "",
            note: form.note ?? "",
            autoRecord: form.autoRecord,
          }}
          submit={(p) => api(`/subscriptions/${form.id}`, "PATCH", body(p))}
        />
      )}
      {log && <Payments sub={log} onClose={() => setLog(null)} />}
    </div>
  );
}
