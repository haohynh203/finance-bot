import { formatVnd, WALLET_TYPES } from "@finance/shared";
import { Archive, ArchiveRestore, List, Pencil, Plus, Scale, Star, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Badge, ICONS } from "../components/Icon";
import { Button, Card, Empty, ErrorState, Skeleton } from "../components/ui";
import { EntityForm, type FieldDef } from "../features/EntityForm";
import { useConfirm } from "../hooks/confirm";
import { useAction, useApi } from "../hooks/data";
import { api } from "../lib/api";
import type { WalletDto } from "../lib/types";

const TYPE_NAMES: Record<(typeof WALLET_TYPES)[number], string> = {
  cash: "Tiền mặt",
  bank: "Ngân hàng",
  ewallet: "Ví điện tử",
  savings: "Ví tiết kiệm",
  other: "Khác",
};
const base: FieldDef[] = [
  { name: "name", label: "Tên ví", type: "text", required: true },
  { name: "type", label: "Loại", type: "select", options: WALLET_TYPES.map((t) => [t, TYPE_NAMES[t]]) },
  {
    name: "icon",
    label: "Icon",
    type: "select",
    options: ["wallet", "banknote", "smartphone", "piggy-bank"].filter((i) => ICONS[i]).map((i) => [i, i]),
  },
  { name: "color", label: "Màu", type: "color" },
  { name: "note", label: "Ghi chú", type: "text" },
  { name: "includeInTotal", label: "Tính vào tổng tài sản", type: "checkbox" },
  { name: "allowNegative", label: "Cho phép số dư âm", type: "checkbox" },
  { name: "isDefault", label: "Đặt làm ví mặc định", type: "checkbox" },
];

export default function Wallets() {
  const q = useApi<WalletDto[]>("/wallets?includeArchived=true");
  const [form, setForm] = useState<{ mode: "create" | "edit" | "reconcile"; wallet?: WalletDto } | null>(null);
  const confirm = useConfirm();
  const patch = useAction(
    ({ id, body }: { id: string; body: object }) => api(`/wallets/${id}`, "PATCH", body),
    "Đã cập nhật ví",
  );
  const remove = useAction(({ id }: { id: string }) => api(`/wallets/${id}`, "DELETE"), "Đã xóa ví");
  const w = form?.wallet;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Ví của tôi</h1>
        <Button onClick={() => setForm({ mode: "create" })}>
          <Plus size={16} />
          Thêm ví
        </Button>
      </div>
      <p className="text-sm text-muted">
        Finance Bot chỉ là sổ thu chi: không kết nối ngân hàng, không chuyển tiền thật.
      </p>
      {q.isLoading ? (
        <Skeleton />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <Empty text="Chưa có ví." />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {q.data.map((x) => (
            <Card key={x.id} className={x.archived ? "opacity-60" : ""}>
              <div className="flex items-center gap-3">
                <Badge icon={x.icon} color={x.color} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">
                    {x.name}{" "}
                    {x.isDefault && (
                      <Star size={14} className="inline fill-amber-400 text-amber-400" aria-label="Mặc định" />
                    )}
                  </p>
                  <p className="text-xs text-muted">
                    {TYPE_NAMES[x.type as keyof typeof TYPE_NAMES]}
                    {x.archived ? " · đã lưu trữ" : ""}
                    {!x.includeInTotal ? " · không tính tổng" : ""}
                  </p>
                </div>
              </div>
              <p className={`mt-3 text-xl font-semibold tabular-nums ${x.balance < 0 ? "text-expense" : ""}`}>
                {formatVnd(x.balance)}
              </p>
              <p className="text-xs text-muted">
                Số dư ban đầu: {formatVnd(x.initialBalance)}
                {x.note ? ` · ${x.note}` : ""}
              </p>
              <div className="mt-2 flex gap-1">
                <Link
                  to={`/transactions?walletId=${x.id}`}
                  aria-label="Lịch sử ví"
                  className="grid min-h-10 place-items-center rounded-lg px-3 hover:bg-bg"
                >
                  <List size={16} />
                </Link>
                <Button variant="ghost" aria-label="Sửa ví" onClick={() => setForm({ mode: "edit", wallet: x })}>
                  <Pencil size={16} />
                </Button>
                {!x.archived && (
                  <Button
                    variant="ghost"
                    aria-label="Đối soát / điều chỉnh số dư"
                    onClick={() => setForm({ mode: "reconcile", wallet: x })}
                  >
                    <Scale size={16} />
                  </Button>
                )}
                {!x.isDefault && (
                  <Button
                    variant="ghost"
                    aria-label={x.archived ? "Khôi phục ví" : "Lưu trữ ví"}
                    onClick={async () => {
                      if (
                        x.archived ||
                        (await confirm(`Lưu trữ ví “${x.name}”? Số dư ví sẽ không còn tính vào tổng.`, "Lưu trữ"))
                      )
                        patch.mutate({ id: x.id, body: { archived: !x.archived } });
                    }}
                  >
                    {x.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                  </Button>
                )}
                {!x.isDefault && (
                  <Button
                    variant="ghost"
                    aria-label="Xóa ví"
                    onClick={async () => {
                      if (await confirm(`Xóa hẳn ví “${x.name}”? Chỉ xóa được khi ví không còn giao dịch.`, "Xóa"))
                        remove.mutate({ id: x.id });
                    }}
                  >
                    <Trash2 size={16} />
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
      {form?.mode === "create" && (
        <EntityForm
          title="Thêm ví"
          onClose={() => setForm(null)}
          fields={[
            ...base.slice(0, 2),
            { name: "initialBalance", label: "Số dư ban đầu", type: "money", allowNegative: true },
            ...base.slice(2),
          ]}
          initial={{
            name: "",
            type: "bank",
            icon: "wallet",
            color: "#6366f1",
            includeInTotal: true,
            allowNegative: true,
            isDefault: false,
          }}
          submit={(p) => api("/wallets", "POST", { ...p, note: p.note ?? undefined })}
        />
      )}
      {form?.mode === "edit" && w && (
        <EntityForm
          title="Sửa ví"
          onClose={() => setForm(null)}
          fields={base}
          initial={{
            name: w.name,
            type: w.type,
            icon: w.icon,
            color: w.color,
            note: w.note ?? "",
            includeInTotal: w.includeInTotal,
            allowNegative: w.allowNegative,
            isDefault: w.isDefault,
          }}
          submit={(p) => api(`/wallets/${w.id}`, "PATCH", { ...p, isDefault: p.isDefault || undefined })}
        />
      )}
      {form?.mode === "reconcile" && w && (
        <EntityForm
          title={`Đối soát ${w.name} (sổ: ${formatVnd(w.balance)})`}
          onClose={() => setForm(null)}
          fields={[
            { name: "actualBalance", label: "Số dư thực tế", type: "money", required: true, allowNegative: true },
            { name: "note", label: "Ghi chú", type: "text" },
          ]}
          initial={{ actualBalance: "" }}
          submit={(p) =>
            api(`/wallets/${w.id}/reconcile`, "POST", { actualBalance: p.actualBalance, note: p.note ?? undefined })
          }
        />
      )}
    </div>
  );
}
