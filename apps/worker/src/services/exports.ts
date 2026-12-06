import { z } from "zod";
import { toLocalDate } from "@finance/shared";
import type { Db, Param } from "../database/db";
import { AppError, mapDbError } from "../utils/errors";
import { newId } from "../utils/crypto";
import { auditStmt, type AuditCtx } from "./audit";
import { listTransactions, type ListFilter } from "./ledger";

/** CSV cell escaping, including spreadsheet formula-injection protection. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_LIMIT = 5000;

export async function transactionsCsv(
  db: Db,
  userId: string,
  tz: string,
  filter: Omit<ListFilter, "page" | "pageSize">,
): Promise<{ csv: string; truncated: boolean; count: number }> {
  const { items, total } = await listTransactions(db, userId, { ...filter, page: 1, pageSize: CSV_LIMIT });
  const header = [
    "id",
    "date",
    "type",
    "amount",
    "currency",
    "wallet",
    "to_wallet",
    "category",
    "title",
    "note",
    "tags",
    "source",
  ];
  const lines = items.map((t) =>
    [
      t.id,
      toLocalDate(t.occurredAt, tz),
      t.type,
      t.amount,
      t.currency,
      t.walletName,
      t.toWalletName,
      t.categoryName,
      t.title,
      t.note,
      t.tags.join(" "),
      t.source,
    ]
      .map(csvCell)
      .join(","),
  );
  return { csv: "﻿" + [header.join(","), ...lines].join("\r\n"), truncated: total > items.length, count: items.length };
}

/** Tables included in a user backup, in foreign-key-safe insert order. */
const BACKUP_TABLES = [
  "wallets",
  "categories",
  "transactions",
  "transaction_tags",
  "budgets",
  "budget_alerts",
  "saving_goals",
  "saving_contributions",
  "subscriptions",
  "subscription_payments",
  "debts",
  "debt_payments",
  "debt_links",
] as const;
/** Added after the first backups were made: older files simply have none. */
const OPTIONAL_TABLES = new Set<Table>(["debts", "debt_payments", "debt_links"]);
type Table = (typeof BACKUP_TABLES)[number];

const COLUMNS: Record<Table, string[]> = {
  wallets: [
    "id",
    "name",
    "type",
    "icon",
    "color",
    "currency",
    "initial_balance",
    "balance",
    "note",
    "include_in_total",
    "allow_negative",
    "archived",
    "sort_order",
    "created_at",
    "updated_at",
  ],
  categories: [
    "id",
    "parent_id",
    "key",
    "name",
    "kind",
    "icon",
    "color",
    "hidden",
    "sort_order",
    "created_at",
    "updated_at",
  ],
  transactions: [
    "id",
    "wallet_id",
    "to_wallet_id",
    "type",
    "amount",
    "currency",
    "wallet_delta",
    "to_wallet_delta",
    "category_id",
    "title",
    "note",
    "occurred_at",
    "source",
    "idempotency_key",
    "version",
    "deleted_at",
    "created_at",
    "updated_at",
  ],
  transaction_tags: ["transaction_id", "tag"],
  debts: [
    "id",
    "person",
    "person_key",
    "direction",
    "amount",
    "paid",
    "due_date",
    "note",
    "status",
    "created_at",
    "updated_at",
  ],
  debt_payments: ["id", "debt_id", "amount", "created_at"],
  debt_links: ["tx_id", "debt_id", "payment_id", "prev_title", "created_at"],
  budgets: [
    "id",
    "name",
    "category_id",
    "amount",
    "period",
    "start_date",
    "end_date",
    "alert_thresholds",
    "alerts_enabled",
    "archived",
    "created_at",
    "updated_at",
  ],
  budget_alerts: ["id", "budget_id", "period_key", "threshold", "spent", "created_at"],
  saving_goals: [
    "id",
    "name",
    "target_amount",
    "saved_amount",
    "start_date",
    "deadline",
    "icon",
    "color",
    "note",
    "status",
    "created_at",
    "updated_at",
  ],
  saving_contributions: ["id", "goal_id", "amount", "note", "idempotency_key", "created_at"],
  subscriptions: [
    "id",
    "name",
    "amount",
    "currency",
    "cycle",
    "custom_days",
    "next_due_date",
    "anchor_day",
    "wallet_id",
    "category_id",
    "auto_record",
    "reminder_days",
    "manage_url",
    "note",
    "status",
    "created_at",
    "updated_at",
  ],
  subscription_payments: ["id", "subscription_id", "due_date", "status", "amount", "transaction_id", "created_at"],
};

export interface Backup {
  format: "finance-backup";
  version: 1;
  exportedAt: string;
  settings: Record<string, Param> | null;
  data: Record<Table, Array<Record<string, Param>>>;
}

export async function exportBackup(db: Db, userId: string): Promise<Backup> {
  const results = await db.batch(
    BACKUP_TABLES.map((t) => db.stmt(`SELECT ${COLUMNS[t].join(", ")} FROM ${t} WHERE user_id = ?`, userId)),
  );
  const data = Object.fromEntries(BACKUP_TABLES.map((t, i) => [t, results[i]!.results])) as Backup["data"];
  const settings = await db.first<Record<string, Param>>(
    `SELECT timezone, currency, ai_enabled, daily_report, weekly_report, monthly_report, report_hour, reminder_hour, budget_alerts, subscription_reminders, evening_reminder, theme, default_wallet_id FROM user_settings WHERE user_id = ?`,
    userId,
  );
  return { format: "finance-backup", version: 1, exportedAt: new Date().toISOString(), settings, data };
}

const cell = z.union([z.string().max(5000), z.number().int(), z.null()]);
const row = z.record(z.string(), cell);
export const backupSchema = z.object({
  format: z.literal("finance-backup"),
  version: z.literal(1),
  exportedAt: z.string(),
  settings: row.nullable(),
  data: z.object(
    Object.fromEntries(
      BACKUP_TABLES.map((t) => [t, OPTIONAL_TABLES.has(t) ? z.array(row).default([]) : z.array(row)]),
    ) as Record<Table, z.ZodArray<typeof row>>,
  ),
});

const ID_COLS = [
  "id",
  "parent_id",
  "wallet_id",
  "to_wallet_id",
  "category_id",
  "transaction_id",
  "budget_id",
  "goal_id",
  "subscription_id",
  "debt_id",
  "tx_id",
  "payment_id",
];
export const MAX_RESTORE_ROWS = 5000;

/**
 * Replace ALL of the user's finance data with a backup, atomically (single batch).
 * Every id is regenerated, so a crafted file can never overwrite or reference another user's rows.
 */
export async function restoreBackup(
  db: Db,
  ctx: AuditCtx,
  raw: unknown,
): Promise<{ restored: Record<string, number> }> {
  const backup = backupSchema.parse(raw) as Backup;
  const totalRows = BACKUP_TABLES.reduce((n, t) => n + backup.data[t].length, 0);
  if (totalRows > MAX_RESTORE_ROWS)
    throw new AppError(
      "VALIDATION_ERROR",
      `Bản sao lưu quá lớn (tối đa ${MAX_RESTORE_ROWS} dòng qua API). Hãy dùng wrangler d1 để khôi phục.`,
    );
  // files made before debts became a separate book carry the transfers the old model made: leave them out
  const legacyDebtTx = new Set(
    backup.data.transactions
      .filter((r) => typeof r.idempotency_key === "string" && /^debt(pay)?:/.test(r.idempotency_key))
      .map((r) => String(r.id)),
  );
  const idMap = new Map<string, string>();
  for (const t of BACKUP_TABLES)
    if (COLUMNS[t].includes("id"))
      for (const r of backup.data[t]) if (typeof r.id === "string") idMap.set(r.id, newId());
  const remap = (v: Param) => {
    if (v === null) return null;
    const mapped = idMap.get(String(v));
    if (!mapped) throw new AppError("VALIDATION_ERROR", "Bản sao lưu có liên kết không hợp lệ.");
    return mapped;
  };
  const stmts: D1PreparedStatement[] = [db.stmt("PRAGMA defer_foreign_keys = ON")];
  for (const t of [...BACKUP_TABLES].reverse()) stmts.push(db.stmt(`DELETE FROM ${t} WHERE user_id = ?`, ctx.userId));
  const restored: Record<string, number> = {};
  for (const t of BACKUP_TABLES) {
    // top-level categories first so parent references resolve
    const rows =
      t === "categories"
        ? [...backup.data[t]].sort((a, b) => Number(!!a.parent_id) - Number(!!b.parent_id))
        : t === "transactions" || t === "transaction_tags"
          ? backup.data[t].filter((r) => !legacyDebtTx.has(String(r[t === "transactions" ? "id" : "transaction_id"])))
          : backup.data[t];
    for (const r of rows) {
      const cols = [...COLUMNS[t], "user_id"];
      const values = COLUMNS[t].map((c) => {
        const v = r[c] ?? null;
        if (ID_COLS.includes(c)) return remap(v);
        if (c === "idempotency_key" && typeof v === "string") return v;
        return v;
      });
      stmts.push(
        db.stmt(
          `INSERT INTO ${t} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
          ...values,
          ctx.userId,
        ),
      );
    }
    restored[t] = rows.length;
  }
  // Ledger integrity: stored balances must equal the ledger recomputation, otherwise roll everything back.
  stmts.push(
    db.stmt(
      `UPDATE wallets SET balance = initial_balance
       + COALESCE((SELECT SUM(wallet_delta) FROM transactions WHERE wallet_id = wallets.id AND deleted_at IS NULL), 0)
       + COALESCE((SELECT SUM(to_wallet_delta) FROM transactions WHERE to_wallet_id = wallets.id AND deleted_at IS NULL), 0)
     WHERE user_id = ?`,
      ctx.userId,
    ),
  );
  // the old "Cho vay & nợ" wallet is empty without those transfers: hide it, like the migration did
  if (legacyDebtTx.size)
    stmts.push(
      db.stmt(
        `UPDATE wallets SET archived = 1 WHERE user_id = ? AND name = 'Cho vay & nợ' AND type = 'other' AND balance = 0`,
        ctx.userId,
      ),
    );
  // Cross-ownership guard: all wallet references must belong to this user, else violate NOT NULL to abort.
  stmts.push(
    db.stmt(
      `UPDATE transactions SET user_id = NULL WHERE user_id = ?1 AND (wallet_id NOT IN (SELECT id FROM wallets WHERE user_id = ?1)
       OR (to_wallet_id IS NOT NULL AND to_wallet_id NOT IN (SELECT id FROM wallets WHERE user_id = ?1)))`,
      ctx.userId,
    ),
  );
  const s = backup.settings;
  const defaultWallet = s?.default_wallet_id ? (idMap.get(String(s.default_wallet_id)) ?? null) : null;
  stmts.push(
    db.stmt(
      `UPDATE user_settings SET default_wallet_id = ?, updated_at = ? WHERE user_id = ?`,
      defaultWallet,
      Date.now(),
      ctx.userId,
    ),
  );
  stmts.push(auditStmt(db, ctx, "restore_backup", "user", ctx.userId, undefined, restored));
  try {
    await db.batch(stmts);
  } catch (e) {
    throw mapDbError(e) ?? new AppError("VALIDATION_ERROR", "Không thể khôi phục: dữ liệu không hợp lệ.");
  }
  return { restored };
}

/** Delete all finance data and the account itself (GDPR-style self-service). */
export async function deleteAccount(db: Db, userId: string) {
  await db.batch([
    db.stmt("PRAGMA defer_foreign_keys = ON"),
    ...[...BACKUP_TABLES].reverse().map((t) => db.stmt(`DELETE FROM ${t} WHERE user_id = ?`, userId)),
    db.stmt(`DELETE FROM users WHERE id = ?`, userId),
  ]);
}
