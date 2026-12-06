import {
  guessCategory,
  parseTransactionText,
  stripDiacritics,
  toLocalDate,
  startOfLocalDay,
  type ParsedItem,
} from "@finance/shared";
import type { Db } from "../database/db";
import type { Env } from "../env";
import { newId } from "../utils/crypto";
import { AppError } from "../utils/errors";
import { errorFields, type Logger } from "../utils/logger";
import { listCategories, type CategoryDto } from "./categories";
import { aiParseTransactions, type AiDeps } from "./gemini";
import { createTransactions, refsFrom, type Refs, type TxDto } from "./ledger";
import { listWallets, pickWallet, type WalletDto } from "./wallets";

/** Natural-language intake: parse → propose → user confirms → ledger. Nothing is saved to the ledger before confirmation. */

export interface Proposal {
  type: "income" | "expense" | "transfer";
  amount: number;
  title: string;
  walletId: string;
  walletName: string;
  toWalletId: string | null;
  toWalletName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  occurredAt: number;
  date: string;
  /** Text around the proposal in the Telegram message, kept so it can be redrawn after a category tap. */
  frame?: { head: string; foot: string };
}

export interface IntakeResult {
  pendingId: string | null;
  proposals: Proposal[];
  problems: string[];
  usedAi: boolean;
  /** Set when the entries were clear enough to be saved at once (only if the caller asked for it). */
  saved: TxDto[] | null;
  categories: CategoryDto[];
  wallets: WalletDto[];
}

export interface IntakeDeps extends AiDeps {
  /** Save clear income/expense entries right away instead of waiting for a tap. */
  autoSave?: boolean;
  requestId?: string;
}

/** Keeps the confirm message readable. */
const MAX_ITEMS = 10;

/**
 * The rules cannot tell what a title is when it has no known word ("Highlands", "Anh Minh"). If the
 * owner already filed the same title under a real category before, reuse that: it is their own choice.
 */
export async function learnedCategories(
  db: Db,
  userId: string,
  items: Array<{ kind: string; title: string; categoryKey: string | null }>,
  categories: CategoryDto[],
): Promise<Map<string, CategoryDto>> {
  const isFallback = (k: string | null) => !k || k === "other_expense" || k === "other_income";
  const titles = [
    ...new Set(items.filter((i) => i.kind !== "transfer" && isFallback(i.categoryKey)).map((i) => i.title)),
  ];
  const found = new Map<string, CategoryDto>();
  if (!titles.length) return found;
  const rows = await db.all<{ title: string; type: string; category_id: string }>(
    `SELECT title, type, category_id FROM transactions
     WHERE user_id = ? AND deleted_at IS NULL AND category_id IS NOT NULL AND title IN (${titles.map(() => "?").join(",")})
     ORDER BY occurred_at ASC`,
    userId,
    ...titles,
  );
  for (const r of rows) {
    const c = categories.find((x) => x.id === r.category_id);
    if (c && c.kind === r.type && !isFallback(c.key)) found.set(`${r.type}|${r.title}`, c);
    else found.delete(`${r.type}|${r.title}`); // the latest choice wins, even if it is "Khác"
  }
  return found;
}

export async function intake(
  db: Db,
  env: Env,
  log: Logger,
  user: { id: string; timezone: string },
  text: string,
  source: string,
  deps: IntakeDeps = {},
  /** Set by /income and /expense: the user's explicit choice wins over keyword detection. */
  forceKind?: "income" | "expense",
): Promise<IntakeResult> {
  const now = Date.now();
  const today = toLocalDate(now, user.timezone);
  const parsed = parseTransactionText(text, today, { explicit: !!forceKind });
  let items: ParsedItem[] = parsed.items;
  let unresolved = parsed.unresolved;
  let questions = parsed.questions;
  let usedAi = false;
  const problems: string[] = [];
  const categories = await listCategories(db, user.id, false);
  const wallets = await listWallets(db, user.id);

  // After an explicit "Chi"/"Thu" with a clear amount, only the category is unknown: the owner picks it with
  // one tap, which is quicker than an AI round trip that would also have to be confirmed.
  const settled = !!forceKind && parsed.items.length > 0 && !parsed.unresolved.length;
  if ((parsed.complex && !settled) || deps.media) {
    const pref = await db.first<{ ai_enabled: number }>(
      `SELECT ai_enabled FROM user_settings WHERE user_id = ?`,
      user.id,
    );
    if (pref?.ai_enabled) {
      const ai = await aiParseTransactions(
        db,
        env,
        log,
        user.id,
        text,
        today,
        categories.map((c) => c.key).filter((k): k is string => !!k),
        wallets.map((w) => w.name),
        deps,
      );
      // An answer that covers less than the rules already did would silently drop transactions.
      if (ai.ok && ai.items.length && ai.items.length >= parsed.items.length) {
        usedAi = true;
        unresolved = [];
        questions = [];
        items = ai.items.map((i) => ({
          kind: i.kind,
          amount: i.amount,
          title: i.title,
          categoryKey: i.categoryKey ?? null,
          walletHint: i.walletHint ?? null,
          toWalletHint: i.toWalletHint ?? null,
          date: i.date ?? today,
        }));
      } else if (!ai.ok && ai.reason !== "disabled") {
        problems.push(
          ai.reason === "limit"
            ? "Đã hết lượt AI hôm nay, chỉ dùng bộ phân tích cơ bản."
            : "AI tạm thời không khả dụng, chỉ dùng bộ phân tích cơ bản.",
        );
      }
    }
  }
  if (forceKind) {
    items = items.map((i) =>
      i.kind === forceKind || i.kind === "transfer"
        ? i
        : { ...i, kind: forceKind, categoryKey: guessCategory(stripDiacritics(i.title.toLowerCase()), forceKind) },
    );
  }
  problems.push(...questions);
  for (const u of unresolved)
    problems.push(`Chưa rõ số tiền hoặc nội dung: “${u}”. Vui lòng nhập lại, ví dụ “cà phê 25k”.`);

  if (items.length > MAX_ITEMS) {
    const dropped = items.slice(MAX_ITEMS).map((i) => `“${i.title}”`);
    problems.push(`Mỗi tin chỉ ghi tối đa ${MAX_ITEMS} khoản. Hãy gửi lại ở tin khác: ${dropped.join(", ")}.`);
  }
  const proposals: Proposal[] = [];
  const learned = await learnedCategories(db, user.id, items.slice(0, MAX_ITEMS), categories);
  for (const it of items.slice(0, MAX_ITEMS)) {
    const wallet = pickWallet(wallets, it.walletHint);
    if (!wallet) {
      problems.push(`Không tìm thấy ví “${it.walletHint ?? ""}” cho “${it.title}”.`);
      continue;
    }
    let to = null;
    if (it.kind === "transfer") {
      to = it.toWalletHint ? pickWallet(wallets, it.toWalletHint) : null;
      if (!to || to.id === wallet.id) {
        problems.push("Chưa xác định được ví nhận. Hãy dùng lệnh /transfer hoặc ghi đúng tên ví.");
        continue;
      }
    }
    const cat =
      it.kind === "transfer"
        ? null
        : (learned.get(`${it.kind}|${it.title}`) ??
          categories.find((c) => c.key === it.categoryKey && c.kind === it.kind) ??
          categories.find((c) => c.key === (it.kind === "income" ? "other_income" : "other_expense")) ??
          null);
    proposals.push({
      type: it.kind,
      amount: it.amount,
      title: it.title,
      walletId: wallet.id,
      walletName: wallet.name,
      toWalletId: to?.id ?? null,
      toWalletName: to?.name ?? null,
      categoryId: cat?.id ?? null,
      categoryName: cat?.name ?? null,
      date: it.date,
      occurredAt: it.date === today ? now : startOfLocalDay(it.date, user.timezone) + 12 * 3600_000,
    });
  }
  if (proposals.length === 1 && proposals[0]!.type !== "transfer")
    proposals[0]!.frame = { head: usedAi ? "(AI đề xuất)" : "", foot: "" };
  const asked = { problems, usedAi, categories, wallets };
  const clear =
    !!deps.autoSave &&
    !usedAi &&
    !problems.length &&
    proposals.length > 0 &&
    proposals.every((p) => p.type === "income" || p.type === "expense");
  if (clear) {
    try {
      const r = await saveProposalsNow(db, user.id, proposals, source, {
        requestId: deps.requestId,
        refs: refsFrom(wallets, categories),
      });
      return { pendingId: r.pendingId, proposals, saved: r.saved, ...asked };
    } catch (e) {
      // e.g. a wallet that may not go negative: fall back to asking
      log.warn("auto-save failed, asking instead", errorFields(e));
    }
  }
  const pendingId = proposals.length ? await createPending(db, user.id, proposals, usedAi ? "ai" : source) : null;
  return { pendingId, proposals, saved: null, ...asked };
}

export async function createPending(
  db: Db,
  userId: string,
  proposals: Proposal[],
  source: string,
  ttlMs = 30 * 60_000,
): Promise<string> {
  const id = newId().replace(/-/g, "");
  const now = Date.now();
  await db.run(
    `INSERT INTO pending_transactions (id, user_id, payload, source, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    userId,
    JSON.stringify(proposals),
    source,
    now + ttlMs,
    now,
  );
  return id;
}

/**
 * Confirm a pending proposal: every item is saved or none is. Deterministic idempotency keys mean a
 * double tap never records anything twice.
 */
export async function confirmPending(db: Db, userId: string, pendingId: string, requestId?: string): Promise<TxDto[]> {
  const row = await db.first<{ payload: string; source: string; status: string; expires_at: number }>(
    `SELECT payload, source, status, expires_at FROM pending_transactions WHERE id = ? AND user_id = ?`,
    pendingId,
    userId,
  );
  if (!row) throw new AppError("NOT_FOUND", "Không tìm thấy giao dịch chờ xác nhận.");
  if (row.status !== "pending")
    throw new AppError(
      "CONFLICT",
      row.status === "confirmed" ? "Giao dịch này đã được lưu." : "Giao dịch này đã bị hủy.",
    );
  if (row.expires_at < Date.now()) throw new AppError("CONFLICT", "Yêu cầu đã hết hạn, vui lòng nhập lại.");
  const proposals = JSON.parse(row.payload) as Proposal[];
  return createTransactions(db, userId, proposalEntries(pendingId, proposals), { source: row.source, requestId }, [
    db.stmt(`UPDATE pending_transactions SET status = 'confirmed' WHERE id = ? AND user_id = ?`, pendingId, userId),
  ]);
}

/** Deterministic keys: confirming the same proposal twice can never record it twice. */
const proposalEntries = (pendingId: string, proposals: Proposal[]) =>
  proposals.map((p, i) => ({
    idempotencyKey: `pending:${pendingId}:${i}`,
    input: {
      type: p.type,
      walletId: p.walletId,
      toWalletId: p.toWalletId,
      amount: p.amount,
      categoryId: p.categoryId,
      title: p.title,
      occurredAt: p.occurredAt,
    },
  }));

/**
 * Save clear proposals in ONE batch, with the already-confirmed pending row alongside so undo-by-group
 * still works. No separate "create pending" and "read pending" round trips.
 */
export async function saveProposalsNow(
  db: Db,
  userId: string,
  proposals: Proposal[],
  source: string,
  opts: { requestId?: string; refs?: Refs } = {},
): Promise<{ pendingId: string; saved: TxDto[] }> {
  const pendingId = newId().replace(/-/g, "");
  const now = Date.now();
  const saved = await createTransactions(
    db,
    userId,
    proposalEntries(pendingId, proposals),
    { source, requestId: opts.requestId },
    [
      db.stmt(
        `INSERT INTO pending_transactions (id, user_id, payload, source, status, expires_at, created_at) VALUES (?, ?, ?, ?, 'confirmed', ?, ?)`,
        pendingId,
        userId,
        JSON.stringify(proposals),
        source,
        now,
        now,
      ),
    ],
    opts.refs,
  );
  return { pendingId, saved };
}

export async function cancelPending(db: Db, userId: string, pendingId: string) {
  await db.run(
    `UPDATE pending_transactions SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'pending'`,
    pendingId,
    userId,
  );
}

async function openSingleProposal(db: Db, userId: string, pendingId: string) {
  const row = await db.first<{ payload: string; status: string; expires_at: number }>(
    `SELECT payload, status, expires_at FROM pending_transactions WHERE id = ? AND user_id = ?`,
    pendingId,
    userId,
  );
  if (!row) throw new AppError("NOT_FOUND", "Không tìm thấy giao dịch chờ xác nhận.");
  if (row.status !== "pending") throw new AppError("CONFLICT", "Giao dịch này đã được xử lý.");
  if (row.expires_at < Date.now()) throw new AppError("CONFLICT", "Yêu cầu đã hết hạn, vui lòng nhập lại.");
  const proposals = JSON.parse(row.payload) as Proposal[];
  const p = proposals[0];
  if (proposals.length !== 1 || !p || p.type === "transfer")
    throw new AppError("VALIDATION_ERROR", "Chỉ đổi nhanh được cho một khoản thu hoặc chi.");
  return p;
}

const saveProposal = (db: Db, userId: string, pendingId: string, p: Proposal) =>
  db.run(
    `UPDATE pending_transactions SET payload = ? WHERE id = ? AND user_id = ? AND status = 'pending'`,
    JSON.stringify([p]),
    pendingId,
    userId,
  );

/** Changes the category of a still-open single-item proposal (the tap on a category button). */
export async function setPendingCategory(
  db: Db,
  userId: string,
  pendingId: string,
  categoryKey: string,
): Promise<Proposal> {
  const p = await openSingleProposal(db, userId, pendingId);
  const cat = await db.first<{ id: string; name: string }>(
    `SELECT id, name FROM categories WHERE user_id = ? AND key = ? AND kind = ? AND hidden = 0`,
    userId,
    categoryKey,
    p.type,
  );
  if (!cat) throw new AppError("NOT_FOUND", "Danh mục không còn tồn tại.");
  p.categoryId = cat.id;
  p.categoryName = cat.name;
  await saveProposal(db, userId, pendingId, p);
  return p;
}

/** Same for the wallet; the wallet is named by the start of its id and must be unambiguous. */
export async function setPendingWallet(
  db: Db,
  userId: string,
  pendingId: string,
  walletTag: string,
): Promise<Proposal> {
  const p = await openSingleProposal(db, userId, pendingId);
  const matches =
    walletTag.length >= 4 ? (await listWallets(db, userId)).filter((w) => w.id.startsWith(walletTag)) : [];
  if (matches.length !== 1) throw new AppError("NOT_FOUND", "Ví không còn tồn tại.");
  p.walletId = matches[0]!.id;
  p.walletName = matches[0]!.name;
  await saveProposal(db, userId, pendingId, p);
  return p;
}

export interface OpenPending {
  id: string;
  proposals: Proposal[];
  createdAt: number;
}

/** Proposals still waiting for a tap, newest first (those from notifications stay open for a day). */
export async function listOpenPending(db: Db, userId: string, limit = 5, olderThanMs = 0): Promise<OpenPending[]> {
  const now = Date.now();
  const rows = await db.all<{ id: string; payload: string; created_at: number }>(
    `SELECT id, payload, created_at FROM pending_transactions
     WHERE user_id = ? AND status = 'pending' AND expires_at > ? AND created_at <= ?
     ORDER BY created_at DESC LIMIT ?`,
    userId,
    now,
    now - olderThanMs,
    limit,
  );
  return rows.map((r) => ({ id: r.id, proposals: JSON.parse(r.payload) as Proposal[], createdAt: r.created_at }));
}
