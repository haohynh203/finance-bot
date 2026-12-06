import { formatVnd } from "@finance/shared";
import { ArrowLeftRight } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "../components/Icon";
import { TYPE_LABEL } from "../lib/format";
import type { TxDto } from "../lib/types";

/** One ledger line. The date is shown by the day heading in <Ledger>. */
export function TransactionRow({ tx, children }: { tx: TxDto; children?: ReactNode }) {
  const positive = tx.type === "income" || tx.type === "refund" || (tx.type === "adjustment" && tx.amount > 0);
  const signed =
    tx.type === "transfer"
      ? formatVnd(tx.amount)
      : formatVnd(tx.type === "expense" ? -tx.amount : tx.amount, { sign: true });
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      {tx.type === "transfer" ? (
        <span className="grid size-9 place-items-center rounded-lg bg-border">
          <ArrowLeftRight size={18} />
        </span>
      ) : (
        <Badge icon={tx.categoryIcon} color={tx.categoryColor} />
      )}
      <div className="min-w-0 flex-1">
        <p className={`truncate text-sm font-medium ${tx.deletedAt ? "line-through opacity-60" : ""}`}>
          {tx.title || tx.categoryName || TYPE_LABEL[tx.type]}
        </p>
        <p className="truncate text-xs text-muted">
          {tx.type === "transfer" ? `${tx.walletName} → ${tx.toWalletName}` : tx.walletName}
          {tx.categoryName ? ` · ${tx.categoryName}` : ""}
          {tx.tags.map((t) => ` #${t}`).join("")}
        </p>
      </div>
      <span
        className={`text-sm font-semibold tabular-nums ${tx.type === "transfer" ? "text-muted" : positive ? "text-income" : "text-expense"}`}
      >
        {signed}
      </span>
      {children}
    </li>
  );
}
