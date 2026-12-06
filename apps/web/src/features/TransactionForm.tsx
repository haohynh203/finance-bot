import { guessCategory, stripDiacritics, toLocalDate } from "@finance/shared";
import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { MoneyInput, readMoney } from "../components/MoneyInput";
import { Button, cx, ErrorState, Field, Input, Modal, Select, Skeleton } from "../components/ui";
import { useAction, useCategories, useSettings, useWallets } from "../hooks/data";
import { useToast } from "../hooks/toast";
import { api, newKey } from "../lib/api";
import { dateToTs, TYPE_LABEL } from "../lib/format";
import { tg } from "../lib/telegram";
import type { IntakeResult, TxDto } from "../lib/types";

function QuickText({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<IntakeResult | null>(null);
  const parse = useAction(async () => setResult(await api<IntakeResult>("/transactions/parse", "POST", { text })));
  const confirm = useAction(
    () => api(`/transactions/pending/${result!.pendingId}/confirm`, "POST"),
    "Đã lưu giao dịch",
    onClose,
  );
  return (
    <div className="mb-4 space-y-2 rounded-lg border border-border p-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) parse.mutate(undefined);
        }}
      >
        <Input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setResult(null);
          }}
          placeholder="Nhập nhanh: cà phê 25k"
          aria-label="Nhập nhanh bằng câu"
        />
        <Button type="submit" variant="outline" disabled={parse.isPending} aria-label="Phân tích">
          <Sparkles size={16} />
        </Button>
      </form>
      {result?.problems.map((p) => (
        <p key={p} className="text-sm text-expense">
          {p}
        </p>
      ))}
      {result?.pendingId && (
        <>
          <ul className="text-sm">
            {result.proposals.map((p, i) => (
              <li key={i}>
                • {TYPE_LABEL[p.type]} {p.amount.toLocaleString("vi-VN")} ₫ — {p.title} ({p.walletName}
                {p.toWalletName ? ` → ${p.toWalletName}` : ""}, {p.date})
              </li>
            ))}
          </ul>
          <Button onClick={() => confirm.mutate(undefined)} disabled={confirm.isPending}>
            Xác nhận lưu
          </Button>
        </>
      )}
    </div>
  );
}

type FormType = "expense" | "income" | "transfer" | "refund";

export function TransactionForm({ tx, onClose }: { tx?: TxDto; onClose: () => void }) {
  const wallets = useWallets();
  const categories = useCategories();
  const settings = useSettings();
  const toast = useToast();
  const tz = settings.data?.timezone ?? "Asia/Ho_Chi_Minh";
  const [type, setType] = useState<TxDto["type"]>(tx?.type ?? "expense");
  const [amount, setAmount] = useState(tx ? String(tx.amount) : "");
  const [walletId, setWalletId] = useState(tx?.walletId ?? "");
  const [toWalletId, setToWalletId] = useState(tx?.toWalletId ?? "");
  const [categoryId, setCategoryId] = useState(tx?.categoryId ?? "");
  // once the owner picks a category by hand, the title no longer changes it
  const [categoryPicked, setCategoryPicked] = useState(!!tx?.categoryId);
  const [title, setTitle] = useState(tx?.title ?? "");
  const [note, setNote] = useState(tx?.note ?? "");
  const [tags, setTags] = useState(tx?.tags.join(", ") ?? "");
  const [date, setDate] = useState(() => toLocalDate(tx?.occurredAt ?? Date.now(), tz));
  const idem = useRef(newKey()); // one key per form instance: double submit / retry cannot create duplicates
  const formRef = useRef<HTMLFormElement>(null);

  const source = walletId || wallets.data?.find((w) => w.isDefault)?.id || wallets.data?.[0]?.id || "";
  const save = useAction(
    async () => {
      const value = readMoney(amount, type === "adjustment");
      if (value === null || value === 0) throw new Error("Vui lòng nhập số tiền rõ ràng.");
      const body = {
        walletId: source,
        toWalletId: type === "transfer" ? toWalletId || null : null,
        amount: value,
        categoryId: type === "transfer" ? null : categoryId || null,
        title,
        note: note || null,
        occurredAt: dateToTs(date, tz, tx?.occurredAt),
        tags: tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      };
      if (tx) await api(`/transactions/${tx.id}`, "PATCH", { ...body, version: tx.version });
      else await api("/transactions", "POST", { ...body, type }, idem.current);
    },
    undefined,
    () => {
      toast(tx ? "Đã cập nhật giao dịch" : "Đã thêm giao dịch");
      onClose();
    },
  );

  // Telegram Main Button mirrors the primary action inside the Mini App
  useEffect(() => {
    const button = tg()?.MainButton;
    if (!button) return;
    const submit = () => formRef.current?.requestSubmit();
    button.setText("Lưu giao dịch");
    button.onClick(submit);
    button.show();
    return () => {
      button.offClick(submit);
      button.hide();
    };
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!save.isPending) save.mutate(undefined);
  };
  const catKind = type === "income" ? "income" : "expense";
  const cats = categories.data?.filter((c) => c.kind === catKind && (!c.hidden || c.id === categoryId)) ?? [];

  return (
    <Modal title={tx ? `Sửa giao dịch · ${TYPE_LABEL[tx.type]}` : "Thêm giao dịch"} onClose={onClose}>
      {wallets.isLoading ? (
        <Skeleton />
      ) : wallets.error ? (
        <ErrorState error={wallets.error} retry={() => wallets.refetch()} />
      ) : (
        <>
          {!tx && <QuickText onClose={onClose} />}
          <form ref={formRef} onSubmit={submit} className="space-y-3">
            {!tx && (
              <div className="grid grid-cols-4 gap-1 rounded-lg bg-bg p-1">
                {(["expense", "income", "transfer", "refund"] as FormType[]).map((t) => (
                  <button
                    type="button"
                    key={t}
                    aria-pressed={type === t}
                    onClick={() => {
                      setType(t);
                      setCategoryId("");
                      setCategoryPicked(false);
                    }}
                    className={cx("rounded-md py-2 text-xs font-medium sm:text-sm", type === t && "bg-card shadow-sm")}
                  >
                    {TYPE_LABEL[t]}
                  </button>
                ))}
              </div>
            )}
            <Field label="Số tiền">
              <MoneyInput value={amount} onChange={setAmount} allowNegative={type === "adjustment"} required />
            </Field>
            {type !== "transfer" && type !== "adjustment" && (
              <Field label="Nội dung">
                <Input
                  value={title}
                  maxLength={120}
                  placeholder={type === "income" ? "Ví dụ: lương tháng 12" : "Ví dụ: ăn phở"}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (categoryPicked) return;
                    const key = guessCategory(stripDiacritics(e.target.value.toLowerCase()), catKind);
                    const found = key ? cats.find((c) => c.key === key) : undefined;
                    setCategoryId(found?.id ?? "");
                  }}
                />
              </Field>
            )}
            <Field label={type === "transfer" ? "Từ ví" : "Ví"}>
              <Select value={source} onChange={(e) => setWalletId(e.target.value)}>
                {wallets.data?.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </Field>
            {type === "transfer" ? (
              <Field label="Đến ví">
                <Select required value={toWalletId} onChange={(e) => setToWalletId(e.target.value)}>
                  <option value="">— Chọn ví nhận —</option>
                  {wallets.data
                    ?.filter((w) => w.id !== source)
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                </Select>
              </Field>
            ) : (
              type !== "adjustment" && (
                <Field label="Danh mục">
                  <Select
                    value={categoryId}
                    onChange={(e) => {
                      setCategoryId(e.target.value);
                      setCategoryPicked(true);
                    }}
                  >
                    <option value="">— Chưa phân loại —</option>
                    {cats.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.parentId ? "↳ " : ""}
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )
            )}
            {(type === "transfer" || type === "adjustment") && (
              <Field label="Nội dung">
                <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
              </Field>
            )}
            <Field label="Ngày">
              <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Ghi chú (không bắt buộc)">
              <Input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <Field label="Nhãn (cách nhau bằng dấu phẩy)">
              <Input value={tags} placeholder="Ví dụ: du lịch, công ty" onChange={(e) => setTags(e.target.value)} />
            </Field>
            <Button type="submit" className="w-full" disabled={save.isPending}>
              {save.isPending ? "Đang lưu…" : "Lưu"}
            </Button>
          </form>
        </>
      )}
    </Modal>
  );
}
