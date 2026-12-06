import { transactionCreateSchema, type TransactionCreateInput, type TransactionType } from "@finance/shared";
import type { z } from "zod";
import type { Db, Param } from "../database/db";
import { AppError, mapDbError, notFound } from "../utils/errors";
import { newId } from "../utils/crypto";
import { auditStmt, type AuditCtx } from "./audit";

/**
 * Ledger rules
 * - Every transaction stores the exact effect it applied to wallet balances (wallet_delta / to_wallet_delta).
 * - Create / update / delete / restore run as ONE D1 batch (single transaction): either all writes land or none.
 * - Balance changes are expressed relative to the stored row (sub-selects), so re-sending the same delete,
 *   restore or update can never double-apply.
 * - Transfers move money between wallets and are excluded from income/expense totals.
 */

export function computeDeltas(type: TransactionType, amount: number): { walletDelta: number; toWalletDelta: number } {
  switch (type) {
    case "income":
    case "refund":
      return { walletDelta: amount, toWalletDelta: 0 };
    case "expense":
      return { walletDelta: -amount, toWalletDelta: 0 };
    case "transfer":
      return { walletDelta: -amount, toWalletDelta: amount };
    case "adjustment":
      return { walletDelta: amount, toWalletDelta: 0 };
  }
}

export interface TxRow {
  id: string;
  user_id: string;
  wallet_id: string;
  to_wallet_id: string | null;
  type: TransactionType;
  amount: number;
  currency: string;
  wallet_delta: number;
  to_wallet_delta: number;
  category_id: string | null;
  title: string;
  note: string | null;
  occurred_at: number;
  source: string;
  idempotency_key: string | null;
  version: number;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface TxDto {
  id: string;
  walletId: string;
  toWalletId: string | null;
  type: TransactionType;
  amount: number;
  currency: string;
  categoryId: string | null;
  title: string;
  note: string | null;
  occurredAt: number;
  source: string;
  tags: string[];
  version: number;
  deletedAt: number | null;
  createdAt: number;
  updatedAt: number;
  walletName?: string;
  toWalletName?: string | null;
  categoryName?: string | null;
  categoryIcon?: string | null;
  categoryColor?: string | null;
}

type ListRow = TxRow & {
  tags: string | null;
  wallet_name: string;
  to_wallet_name: string | null;
  category_name: string | null;
  category_icon: string | null;
  category_color: string | null;
};

export function toDto(r: TxRow & Partial<ListRow>): TxDto {
  return {
    id: r.id,
    walletId: r.wallet_id,
    toWalletId: r.to_wallet_id,
    type: r.type,
    amount: r.amount,
    currency: r.currency,
    categoryId: r.category_id,
    title: r.title,
    note: r.note,
    occurredAt: r.occurred_at,
    source: r.source,
    tags: r.tags ? r.tags.split("\u001f").filter(Boolean) : [],
    version: r.version,
    deletedAt: r.deleted_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    walletName: r.wallet_name,
    toWalletName: r.to_wallet_name ?? null,
    categoryName: r.category_name ?? null,
    categoryIcon: r.category_icon ?? null,
    categoryColor: r.category_color ?? null,
  };
}

const SELECT_TX = `SELECT t.*, w.name AS wallet_name, tw.name AS to_wallet_name, c.name AS category_name, c.icon AS category_icon, c.color AS category_color,
  (SELECT group_concat(tag, char(31)) FROM transaction_tags g WHERE g.transaction_id = t.id) AS tags
  FROM transactions t JOIN wallets w ON w.id = t.wallet_id LEFT JOIN wallets tw ON tw.id = t.to_wallet_id LEFT JOIN categories c ON c.id = t.category_id`;

export async function getTransaction(db: Db, userId: string, id: string): Promise<TxDto> {
  const row = await db.first<ListRow>(`${SELECT_TX} WHERE t.id = ? AND t.user_id = ?`, id, userId);
  if (!row) throw notFound("Không tìm thấy giao dịch.");
  return toDto(row);
}

export interface Refs {
  wallets: Map<string, { archived: number; currency: string }>;
  categoryKinds: Map<string, string>;
}

/** Build the lookup from wallets and categories the caller already loaded (saves two queries). */
export function refsFrom(
  wallets: Array<{ id: string; archived: boolean; currency: string }>,
  categories: Array<{ id: string; kind: string }>,
): Refs {
  return {
    wallets: new Map(wallets.map((w) => [w.id, { archived: w.archived ? 1 : 0, currency: w.currency }])),
    categoryKinds: new Map(categories.map((c) => [c.id, c.kind])),
  };
}

/** Everything needed to validate any number of transactions, in two queries. */
async function loadRefs(db: Db, userId: string): Promise<Refs> {
  const [wallets, categories] = await Promise.all([
    db.all<{ id: string; archived: number; currency: string }>(
      `SELECT id, archived, currency FROM wallets WHERE user_id = ?`,
      userId,
    ),
    db.all<{ id: string; kind: string }>(`SELECT id, kind FROM categories WHERE user_id = ?`, userId),
  ]);
  return {
    wallets: new Map(wallets.map((w) => [w.id, w])),
    categoryKinds: new Map(categories.map((c) => [c.id, c.kind])),
  };
}

/** Returns the source wallet's currency. */
function checkRefs(
  refs: Refs,
  type: TransactionType,
  walletId: string,
  toWalletId: string | null | undefined,
  categoryId: string | null | undefined,
): string {
  const used = [walletId, ...(toWalletId ? [toWalletId] : [])].map((id) => refs.wallets.get(id));
  if (used.some((w) => !w)) throw new AppError("VALIDATION_ERROR", "Ví không tồn tại.");
  if (used.some((w) => w!.archived)) throw new AppError("VALIDATION_ERROR", "Ví đã được lưu trữ.");
  if (categoryId) {
    const kind = refs.categoryKinds.get(categoryId);
    if (!kind) throw new AppError("VALIDATION_ERROR", "Danh mục không tồn tại.");
    const expected = type === "income" ? "income" : type === "expense" || type === "refund" ? "expense" : null;
    if (expected && kind !== expected)
      throw new AppError("VALIDATION_ERROR", "Danh mục không phù hợp với loại giao dịch.");
  }
  return used[0]!.currency;
}

async function runBatch(db: Db, stmts: D1PreparedStatement[]) {
  try {
    return await db.batch(stmts);
  } catch (err) {
    throw mapDbError(err) ?? err;
  }
}

const reverseStmts = (db: Db, id: string, whereDeleted: "IS NULL" | "IS NOT NULL", sign: "-" | "+") => [
  db.stmt(
    `UPDATE wallets SET balance = balance ${sign} (SELECT wallet_delta FROM transactions WHERE id = ?1 AND deleted_at ${whereDeleted}), updated_at = ?2
           WHERE id = (SELECT wallet_id FROM transactions WHERE id = ?1 AND deleted_at ${whereDeleted})`,
    id,
    Date.now(),
  ),
  db.stmt(
    `UPDATE wallets SET balance = balance ${sign} (SELECT to_wallet_delta FROM transactions WHERE id = ?1 AND deleted_at ${whereDeleted}), updated_at = ?2
           WHERE id = (SELECT to_wallet_id FROM transactions WHERE id = ?1 AND deleted_at ${whereDeleted})`,
    id,
    Date.now(),
  ),
];

export interface CreateOpts {
  source: string;
  idempotencyKey?: string | null;
  requestId?: string | null;
}

/** The statements that record one validated transaction; the caller runs them in a single batch. */
function insertStmts(db: Db, userId: string, input: TransactionCreateInput, refs: Refs, opts: CreateOpts) {
  const currency = checkRefs(refs, input.type, input.walletId, input.toWalletId, input.categoryId);
  const id = newId();
  const now = Date.now();
  const { walletDelta, toWalletDelta } = computeDeltas(input.type, input.amount);
  const toWalletId = input.type === "transfer" ? input.toWalletId! : null;
  const categoryId = input.categoryId ?? null;
  const ctx: AuditCtx = { userId, source: opts.source, requestId: opts.requestId };
  const tags = [...new Set(input.tags.map((t) => t.toLowerCase()))];
  const stmts = [
    db.stmt(
      `INSERT INTO transactions (id, user_id, wallet_id, to_wallet_id, type, amount, currency, wallet_delta, to_wallet_delta, category_id, title, note, occurred_at, source, idempotency_key, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      userId,
      input.walletId,
      toWalletId,
      input.type,
      input.amount,
      currency,
      walletDelta,
      toWalletDelta,
      categoryId,
      input.title,
      input.note ?? null,
      input.occurredAt ?? now,
      opts.source,
      opts.idempotencyKey ?? null,
      now,
      now,
    ),
    db.stmt(
      `UPDATE wallets SET balance = balance + ?, updated_at = ? WHERE id = ? AND user_id = ?`,
      walletDelta,
      now,
      input.walletId,
      userId,
    ),
    ...(toWalletId
      ? [
          db.stmt(
            `UPDATE wallets SET balance = balance + ?, updated_at = ? WHERE id = ? AND user_id = ?`,
            toWalletDelta,
            now,
            toWalletId,
            userId,
          ),
        ]
      : []),
    ...tags.map((t) =>
      db.stmt(`INSERT INTO transaction_tags (transaction_id, user_id, tag) VALUES (?, ?, ?)`, id, userId, t),
    ),
    auditStmt(db, ctx, "create", "transaction", id, undefined, { ...input, walletDelta, toWalletDelta }),
  ];
  return { id, stmts };
}

async function findByKeys(db: Db, userId: string, keys: string[]): Promise<TxDto[]> {
  const rows = await db.all<ListRow & { idempotency_key: string }>(
    `${SELECT_TX} WHERE t.user_id = ? AND t.idempotency_key IN (${keys.map(() => "?").join(",")})`,
    userId,
    ...keys,
  );
  const byKey = new Map(rows.map((r) => [r.idempotency_key, toDto(r)]));
  return keys.flatMap((k) => byKey.get(k) ?? []);
}

/**
 * Record several transactions as ONE batch: all of them or none. Each needs its own idempotency key,
 * so a concurrent repeat rolls back and gets the already saved rows. `extra` commits together with them.
 */
export async function createTransactions(
  db: Db,
  userId: string,
  entries: Array<{ input: z.input<typeof transactionCreateSchema>; idempotencyKey: string }>,
  opts: Omit<CreateOpts, "idempotencyKey">,
  extra: D1PreparedStatement[] = [],
  known?: Refs,
): Promise<TxDto[]> {
  const inputs = entries.map((e) => transactionCreateSchema.parse(e.input));
  const refs = known ?? (await loadRefs(db, userId));
  const stmts = inputs.flatMap(
    (input, i) => insertStmts(db, userId, input, refs, { ...opts, idempotencyKey: entries[i]!.idempotencyKey }).stmts,
  );
  const keys = entries.map((e) => e.idempotencyKey);
  try {
    await runBatch(db, [...stmts, ...extra]);
  } catch (err) {
    if (err instanceof AppError && err.code === "DUPLICATE") {
      const saved = await findByKeys(db, userId, keys);
      if (saved.length === keys.length) return saved;
    }
    throw err;
  }
  return findByKeys(db, userId, keys);
}

export async function createTransaction(
  db: Db,
  userId: string,
  raw: z.input<typeof transactionCreateSchema>,
  opts: CreateOpts,
): Promise<{ tx: TxDto; created: boolean }> {
  const input: TransactionCreateInput = transactionCreateSchema.parse(raw);
  if (opts.idempotencyKey) {
    const existing = await db.first<{ id: string }>(
      `SELECT id FROM transactions WHERE user_id = ? AND idempotency_key = ?`,
      userId,
      opts.idempotencyKey,
    );
    if (existing) return { tx: await getTransaction(db, userId, existing.id), created: false };
  }
  const refs = await loadRefs(db, userId);
  const { id, stmts } = insertStmts(db, userId, input, refs, opts);
  try {
    await runBatch(db, stmts);
  } catch (err) {
    if (err instanceof AppError && err.code === "DUPLICATE" && opts.idempotencyKey) {
      const existing = await db.first<{ id: string }>(
        `SELECT id FROM transactions WHERE user_id = ? AND idempotency_key = ?`,
        userId,
        opts.idempotencyKey,
      );
      if (existing) return { tx: await getTransaction(db, userId, existing.id), created: false };
    }
    throw err;
  }
  return { tx: await getTransaction(db, userId, id), created: true };
}

export interface UpdateInput {
  walletId?: string;
  toWalletId?: string | null;
  amount?: number;
  categoryId?: string | null;
  title?: string;
  note?: string | null;
  occurredAt?: number;
  tags?: string[];
}

export async function updateTransaction(
  db: Db,
  userId: string,
  id: string,
  patch: UpdateInput,
  ctx: { source: string; requestId?: string | null; expectedVersion?: number },
): Promise<TxDto> {
  const cur = await getTransaction(db, userId, id);
  if (cur.deletedAt) throw new AppError("CONFLICT", "Giao dịch đã bị xóa.");
  if (ctx.expectedVersion !== undefined && ctx.expectedVersion !== cur.version) throw new AppError("CONFLICT");
  const next = {
    walletId: patch.walletId ?? cur.walletId,
    toWalletId: cur.type === "transfer" ? (patch.toWalletId ?? cur.toWalletId) : null,
    amount: patch.amount ?? cur.amount,
    categoryId: patch.categoryId === undefined ? cur.categoryId : patch.categoryId,
    title: patch.title ?? cur.title,
    note: patch.note === undefined ? cur.note : patch.note,
    occurredAt: patch.occurredAt ?? cur.occurredAt,
  };
  // Re-validate the full resulting transaction with the same rules as creation
  transactionCreateSchema.parse({ type: cur.type, ...next, tags: patch.tags ?? cur.tags });
  const currency = checkRefs(await loadRefs(db, userId), cur.type, next.walletId, next.toWalletId, next.categoryId);
  const { walletDelta, toWalletDelta } = computeDeltas(cur.type, next.amount);
  const now = Date.now();
  const audit: AuditCtx = { userId, source: ctx.source, requestId: ctx.requestId };
  const stmts: D1PreparedStatement[] = [
    // Apply the NET change per wallet in one statement (while the row still holds the old values), so a
    // non-negative wallet is only checked against its final balance, never an intermediate one.
    db.stmt(
      `UPDATE wallets SET balance = balance
               - COALESCE((SELECT wallet_delta FROM transactions WHERE id = ?1 AND deleted_at IS NULL AND wallet_id = wallets.id), 0)
               - COALESCE((SELECT to_wallet_delta FROM transactions WHERE id = ?1 AND deleted_at IS NULL AND to_wallet_id = wallets.id), 0)
               + CASE WHEN id = ?2 THEN ?3 ELSE 0 END
               + CASE WHEN id = ?4 THEN ?5 ELSE 0 END,
             updated_at = ?6
             WHERE user_id = ?7
               AND EXISTS (SELECT 1 FROM transactions WHERE id = ?1 AND user_id = ?7 AND deleted_at IS NULL)
               AND (id = ?2 OR id = ?4 OR id IN (SELECT wallet_id FROM transactions WHERE id = ?1) OR id IN (SELECT to_wallet_id FROM transactions WHERE id = ?1))`,
      id,
      next.walletId,
      walletDelta,
      next.toWalletId,
      toWalletDelta,
      now,
      userId,
    ),
    db.stmt(
      `UPDATE transactions SET wallet_id = ?, to_wallet_id = ?, amount = ?, currency = ?, wallet_delta = ?, to_wallet_delta = ?, category_id = ?, title = ?, note = ?, occurred_at = ?, version = version + 1, updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
      next.walletId,
      next.toWalletId,
      next.amount,
      currency,
      walletDelta,
      toWalletDelta,
      next.categoryId,
      next.title,
      next.note,
      next.occurredAt,
      now,
      id,
      userId,
    ),
  ];
  if (patch.tags) {
    stmts.push(db.stmt(`DELETE FROM transaction_tags WHERE transaction_id = ? AND user_id = ?`, id, userId));
    for (const t of new Set(patch.tags.map((x) => x.toLowerCase())))
      stmts.push(
        db.stmt(`INSERT INTO transaction_tags (transaction_id, user_id, tag) VALUES (?, ?, ?)`, id, userId, t),
      );
  }
  stmts.push(auditStmt(db, audit, "update", "transaction", id, cur, { ...next, walletDelta, toWalletDelta }));
  await runBatch(db, stmts);
  return getTransaction(db, userId, id);
}

/** Soft delete. Reverses the balance effect atomically; repeating it is a no-op. */
export async function deleteTransaction(
  db: Db,
  userId: string,
  id: string,
  ctx: { source: string; requestId?: string | null },
): Promise<TxDto> {
  const cur = await getTransaction(db, userId, id);
  if (cur.deletedAt) return cur;
  await runBatch(db, [
    ...reverseStmts(db, id, "IS NULL", "-"),
    db.stmt(
      `UPDATE transactions SET deleted_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
      Date.now(),
      Date.now(),
      id,
      userId,
    ),
    auditStmt(db, { userId, ...ctx }, "delete", "transaction", id, cur),
  ]);
  return getTransaction(db, userId, id);
}

/**
 * Soft delete a group in ONE batch. Each wallet changes by its net total, so a non-negative wallet is
 * only checked against the final balance. Returns how many were still live.
 */
export async function deleteTransactions(
  db: Db,
  userId: string,
  ids: string[],
  ctx: { source: string; requestId?: string | null },
): Promise<number> {
  if (!ids.length) return 0;
  const marks = ids.map(() => "?").join(",");
  const rows = await db.all<ListRow>(
    `${SELECT_TX} WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.id IN (${marks})`,
    userId,
    ...ids,
  );
  if (!rows.length) return 0;
  const now = Date.now();
  const walletIds = [...new Set(rows.flatMap((r) => [r.wallet_id, ...(r.to_wallet_id ? [r.to_wallet_id] : [])]))];
  // numbered parameters: ?1 user, ?2 time, then the ids
  const list = ids.map((_, i) => `?${i + 3}`).join(",");
  const sum = (delta: string, column: string) =>
    `COALESCE((SELECT SUM(${delta}) FROM transactions WHERE user_id = ?1 AND deleted_at IS NULL AND ${column} = wallets.id AND id IN (${list})), 0)`;
  await runBatch(db, [
    ...walletIds.map((walletId) =>
      db.stmt(
        `UPDATE wallets SET balance = balance - ${sum("wallet_delta", "wallet_id")} - ${sum("to_wallet_delta", "to_wallet_id")}, updated_at = ?2
           WHERE user_id = ?1 AND id = ?${ids.length + 3}`,
        userId,
        now,
        ...ids,
        walletId,
      ),
    ),
    db.stmt(
      `UPDATE transactions SET deleted_at = ?2, updated_at = ?2, version = version + 1
         WHERE user_id = ?1 AND deleted_at IS NULL AND id IN (${list})`,
      userId,
      now,
      ...ids,
    ),
    ...rows.map((r) => auditStmt(db, { userId, ...ctx }, "delete", "transaction", r.id, toDto(r))),
  ]);
  return rows.length;
}

/** Undo a delete. Re-applies the stored effect; repeating it is a no-op. */
export async function restoreTransaction(
  db: Db,
  userId: string,
  id: string,
  ctx: { source: string; requestId?: string | null },
): Promise<TxDto> {
  const cur = await getTransaction(db, userId, id);
  if (!cur.deletedAt) return cur;
  const archived = await db.first<{ n: number }>(
    `SELECT COUNT(*) AS n FROM wallets WHERE id IN (?, ?) AND archived = 1`,
    cur.walletId,
    cur.toWalletId ?? "",
  );
  if (archived && archived.n > 0) throw new AppError("VALIDATION_ERROR", "Ví của giao dịch đã được lưu trữ.");
  await runBatch(db, [
    ...reverseStmts(db, id, "IS NOT NULL", "+"),
    db.stmt(
      `UPDATE transactions SET deleted_at = NULL, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL`,
      Date.now(),
      id,
      userId,
    ),
    auditStmt(db, { userId, ...ctx }, "restore", "transaction", id),
  ]);
  return getTransaction(db, userId, id);
}

export async function duplicateTransaction(db: Db, userId: string, id: string, ctx: CreateOpts) {
  const cur = await getTransaction(db, userId, id);
  return createTransaction(
    db,
    userId,
    {
      type: cur.type,
      walletId: cur.walletId,
      toWalletId: cur.toWalletId,
      amount: cur.amount,
      categoryId: cur.categoryId,
      title: cur.title,
      note: cur.note,
      tags: cur.tags,
      occurredAt: Date.now(),
    },
    ctx,
  );
}

export interface ListFilter {
  page: number;
  pageSize: number;
  q?: string;
  type?: TransactionType;
  walletId?: string;
  categoryId?: string;
  start?: number;
  end?: number;
  sort: "occurred_at" | "amount" | "created_at";
  order: "asc" | "desc";
  includeDeleted?: boolean;
}

export async function listTransactions(
  db: Db,
  userId: string,
  f: ListFilter,
): Promise<{ items: TxDto[]; total: number; page: number; pageSize: number }> {
  const where: string[] = ["t.user_id = ?"];
  const params: Param[] = [userId];
  if (!f.includeDeleted) where.push("t.deleted_at IS NULL");
  if (f.type) {
    where.push("t.type = ?");
    params.push(f.type);
  }
  if (f.walletId) {
    where.push("(t.wallet_id = ? OR t.to_wallet_id = ?)");
    params.push(f.walletId, f.walletId);
  }
  if (f.categoryId) {
    where.push("(t.category_id = ? OR c.parent_id = ?)");
    params.push(f.categoryId, f.categoryId);
  }
  if (f.start !== undefined) {
    where.push("t.occurred_at >= ?");
    params.push(f.start);
  }
  if (f.end !== undefined) {
    where.push("t.occurred_at < ?");
    params.push(f.end);
  }
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
    where.push(
      `(t.title LIKE ? ESCAPE '\\' OR t.note LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM transaction_tags g WHERE g.transaction_id = t.id AND g.tag LIKE ? ESCAPE '\\'))`,
    );
    params.push(like, like, like);
  }
  const sortCol = { occurred_at: "t.occurred_at", amount: "t.amount", created_at: "t.created_at" }[f.sort];
  const dir = f.order === "asc" ? "ASC" : "DESC";
  const whereSql = where.join(" AND ");
  const [countRes, listRes] = await db.batch([
    db.stmt(
      `SELECT COUNT(*) AS n FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE ${whereSql}`,
      ...params,
    ),
    db.stmt(
      `${SELECT_TX} WHERE ${whereSql} ORDER BY ${sortCol} ${dir}, t.created_at ${dir} LIMIT ? OFFSET ?`,
      ...params,
      f.pageSize,
      (f.page - 1) * f.pageSize,
    ),
  ]);
  const total = (countRes!.results[0] as { n: number } | undefined)?.n ?? 0;
  return { items: (listRes!.results as ListRow[]).map(toDto), total, page: f.page, pageSize: f.pageSize };
}

/** Recompute a wallet balance from the ledger (used by reconciliation checks and tests). */
export async function ledgerBalance(
  db: Db,
  userId: string,
  walletId: string,
): Promise<{ stored: number; computed: number } | null> {
  return db.first<{ stored: number; computed: number }>(
    `SELECT w.balance AS stored,
       w.initial_balance
       + COALESCE((SELECT SUM(wallet_delta) FROM transactions WHERE wallet_id = w.id AND deleted_at IS NULL), 0)
       + COALESCE((SELECT SUM(to_wallet_delta) FROM transactions WHERE to_wallet_id = w.id AND deleted_at IS NULL), 0) AS computed
     FROM wallets w WHERE w.id = ? AND w.user_id = ?`,
    walletId,
    userId,
  );
}
