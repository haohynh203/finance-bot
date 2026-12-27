import { formatVnd, toLocalDate } from "@finance/shared";
import { Copy, Download, EllipsisVertical, History, Pencil, SlidersHorizontal, Trash2, Undo2 } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button, Card, cx, Empty, ErrorState, Field, Input, Modal, Select, Skeleton } from "../components/ui";
import { TransactionForm } from "../features/TransactionForm";
import { Ledger } from "../features/Ledger";
import { useConfirm } from "../hooks/confirm";
import { useAction, useApi, useCategories, useSettings, useWallets } from "../hooks/data";
import { useToast } from "../hooks/toast";
import { api, download } from "../lib/api";
import { TYPE_LABEL } from "../lib/format";
import type { TxDto } from "../lib/types";

const ACTION_LABEL: Record<string, string> = { create: "Tạo", update: "Sửa", delete: "Xóa", restore: "Khôi phục" };
interface AuditRow {
  id: string;
  action: string;
  source: string;
  createdAt: number;
  before: { amount?: number; title?: string } | null;
  after: { amount?: number; title?: string } | null;
}

function HistoryModal({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useApi<AuditRow[]>(`/transactions/${id}/history`);
  return (
    <Modal title="Lịch sử thay đổi" onClose={onClose}>
      {q.isLoading ? (
        <Skeleton />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : (
        <ul className="divide-y divide-border">
          {q.data?.map((h) => (
            <li key={h.id} className="py-2 text-sm">
              <b>{ACTION_LABEL[h.action] ?? h.action}</b> · {h.source} · {new Date(h.createdAt).toLocaleString("vi-VN")}
              {h.action === "update" && (
                <p className="text-xs text-muted">
                  Số tiền: {h.before?.amount} → {h.after?.amount} · Tiêu đề: “{h.before?.title}” → “{h.after?.title}”
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export default function Transactions() {
  const [sp, setSp] = useSearchParams();
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    if (k !== "page") n.delete("page");
    setSp(n, { replace: true });
  };
  const page = Number(sp.get("page") ?? 1);
  const query = new URLSearchParams(sp);
  query.delete("period");
  query.set("page", String(page));
  const q = useApi<{ items: TxDto[]; total: number; pageSize: number }>(`/transactions?${query}`, {
    keepPrevious: true,
  });
  const wallets = useWallets();
  const categories = useCategories();
  const tz = useSettings().data?.timezone ?? "Asia/Ho_Chi_Minh";
  const confirm = useConfirm();
  const toast = useToast();
  const [editing, setEditing] = useState<TxDto | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const activeFilters = ["q", "type", "walletId", "categoryId", "from", "to", "includeDeleted"].filter((k) =>
    sp.get(k),
  ).length;
  // phones: filters stay folded so the ledger is visible; the badge shows how many are active
  const [showFilters, setShowFilters] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null); // phones: actions are shown for one row at a time
  const restore = useAction((id: string) => api(`/transactions/${id}/restore`, "POST"), "Đã khôi phục");
  const remove = useAction(async (id: string) => {
    await api(`/transactions/${id}`, "DELETE");
    toast("Đã xóa giao dịch", "ok", { label: "Hoàn tác", run: () => restore.mutate(id) });
  });
  const duplicate = useAction((id: string) => api(`/transactions/${id}/duplicate`, "POST"), "Đã nhân bản");
  const exportCsv = useAction(() =>
    download(`/export/transactions.csv?${query}`, `finance-${toLocalDate(Date.now(), tz)}.csv`),
  );
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;
  // Derive quick 1-tap templates from repeated transactions on the current page (no extra table or query).
  const quickTemplates = (() => {
    const map = new Map<string, { tx: TxDto; count: number }>();
    for (const tx of q.data?.items ?? []) {
      if (tx.deletedAt || (tx.type !== "expense" && tx.type !== "income") || !tx.title) continue;
      const key = `${tx.type}|${tx.title.trim().toLowerCase()}|${tx.amount}|${tx.walletId}`;
      const hit = map.get(key);
      if (hit) hit.count++;
      else map.set(key, { tx, count: 1 });
    }
    return [...map.values()]
      .filter((x) => x.count >= 2)
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map((x) => x.tx);
  })();
  const filter = (k: string, label: string, options: Array<[string, string]>) => (
    <Select aria-label={label} value={sp.get(k) ?? ""} onChange={(e) => set(k, e.target.value)}>
      <option value="">{label}</option>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </Select>
  );
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Giao dịch</h1>
        <Button variant="outline" onClick={() => exportCsv.mutate(undefined)}>
          <Download size={16} />
          CSV
        </Button>
      </div>
      {quickTemplates.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted">Ghi nhanh:</span>
          {quickTemplates.map((tx) => (
            <Button
              key={tx.id}
              variant="outline"
              className="!py-1 !text-xs"
              disabled={duplicate.isPending}
              onClick={() => duplicate.mutate(tx.id)}
            >
              {tx.title} · {formatVnd(tx.amount)}
            </Button>
          ))}
        </div>
      )}
      <Card className="!p-3 sm:!p-5">
        <div className="flex gap-2 sm:hidden">
          <Button
            variant="outline"
            className="w-full"
            aria-expanded={showFilters}
            aria-controls="tx-filters"
            onClick={() => setShowFilters(!showFilters)}
          >
            <SlidersHorizontal size={16} />
            {showFilters ? "Ẩn bộ lọc" : "Tìm và lọc"}
            {activeFilters > 0 && (
              <span className="rounded-full bg-primary px-2 text-xs text-primary-fg">{activeFilters}</span>
            )}
          </Button>
          {activeFilters > 0 && (
            <Button
              variant="ghost"
              className="shrink-0"
              onClick={() => setSp(new URLSearchParams(), { replace: true })}
            >
              Xóa lọc
            </Button>
          )}
        </div>
        <div
          id="tx-filters"
          className={cx("grid-cols-2 gap-2 sm:grid lg:grid-cols-4", showFilters ? "mt-3 grid" : "hidden")}
        >
          <div className="col-span-2 sm:col-span-1">
            <Input
              aria-label="Từ khóa"
              placeholder="Từ khóa"
              value={sp.get("q") ?? ""}
              onChange={(e) => set("q", e.target.value)}
            />
          </div>
          {filter("type", "Mọi loại", Object.entries(TYPE_LABEL))}
          {filter("walletId", "Mọi ví", wallets.data?.map((w) => [w.id, w.name]) ?? [])}
          {filter("categoryId", "Mọi danh mục", categories.data?.map((c) => [c.id, c.name]) ?? [])}
          <Select
            aria-label="Sắp xếp"
            value={`${sp.get("sort") ?? "occurred_at"}:${sp.get("order") ?? "desc"}`}
            onChange={(e) => {
              const [s, o] = e.target.value.split(":");
              const n = new URLSearchParams(sp);
              n.set("sort", s!);
              n.set("order", o!);
              n.delete("page");
              setSp(n, { replace: true });
            }}
          >
            <option value="occurred_at:desc">Mới nhất</option>
            <option value="occurred_at:asc">Cũ nhất</option>
            <option value="amount:desc">Số tiền giảm dần</option>
            <option value="amount:asc">Số tiền tăng dần</option>
          </Select>
          <div className="col-span-2 sm:col-span-1">
            <Field label="Từ ngày">
              <Input type="date" value={sp.get("from") ?? ""} onChange={(e) => set("from", e.target.value)} />
            </Field>
          </div>
          <div className="col-span-2 sm:col-span-1">
            <Field label="Đến ngày">
              <Input type="date" value={sp.get("to") ?? ""} onChange={(e) => set("to", e.target.value)} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={sp.get("includeDeleted") === "true"}
              onChange={(e) => set("includeDeleted", e.target.checked ? "true" : "")}
            />
            Hiện đã xóa
          </label>
        </div>
      </Card>
      <Card>
        {q.isLoading ? (
          <Skeleton rows={6} />
        ) : q.error ? (
          <ErrorState error={q.error} retry={() => q.refetch()} />
        ) : !q.data?.items.length ? (
          <Empty text="Không có giao dịch phù hợp." />
        ) : (
          <Ledger
            items={q.data.items}
            tz={tz}
            // a day can span two pages or be re-ordered by amount, so totals are only exact on one full page
            totals={(sp.get("sort") ?? "occurred_at") === "occurred_at" && pages === 1}
            actions={(t) => (
              <>
                <Button
                  variant="ghost"
                  className="!px-2 text-muted sm:!hidden"
                  aria-label="Thao tác"
                  aria-expanded={openRow === t.id}
                  onClick={() => setOpenRow(openRow === t.id ? null : t.id)}
                >
                  <EllipsisVertical size={16} />
                </Button>
                <div
                  className={cx(
                    "w-full justify-end text-muted sm:flex sm:w-auto",
                    openRow === t.id ? "flex" : "hidden",
                  )}
                >
                  {t.deletedAt ? (
                    <Button variant="ghost" aria-label="Khôi phục" onClick={() => restore.mutate(t.id)}>
                      <Undo2 size={16} />
                    </Button>
                  ) : (
                    <>
                      <Button variant="ghost" aria-label="Sửa" onClick={() => setEditing(t)}>
                        <Pencil size={16} />
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label="Nhân bản"
                        disabled={duplicate.isPending}
                        onClick={() => duplicate.mutate(t.id)}
                      >
                        <Copy size={16} />
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label="Xóa"
                        onClick={async () => {
                          if (await confirm("Xóa giao dịch này? Số dư ví sẽ được hoàn lại.")) remove.mutate(t.id);
                        }}
                      >
                        <Trash2 size={16} />
                      </Button>
                    </>
                  )}
                  <Button variant="ghost" aria-label="Lịch sử" onClick={() => setHistory(t.id)}>
                    <History size={16} />
                  </Button>
                </div>
              </>
            )}
          />
        )}
        {q.data && q.data.total > 0 && (
          <div className="mt-3 flex items-center justify-between text-sm">
            <span className="text-muted">{q.data.total} giao dịch</span>
            <span className="flex items-center gap-2">
              <Button variant="outline" disabled={page <= 1} onClick={() => set("page", String(page - 1))}>
                Trước
              </Button>
              {page}/{pages}
              <Button variant="outline" disabled={page >= pages} onClick={() => set("page", String(page + 1))}>
                Sau
              </Button>
            </span>
          </div>
        )}
      </Card>
      {editing && <TransactionForm tx={editing} onClose={() => setEditing(null)} />}
      {history && <HistoryModal id={history} onClose={() => setHistory(null)} />}
    </div>
  );
}
