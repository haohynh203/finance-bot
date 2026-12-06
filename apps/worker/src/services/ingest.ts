import {
  looksLikeOtp,
  looksLikeTransaction,
  looksPromotional,
  parseBankNotification,
  stripDiacritics,
  toLocalDate,
} from "@finance/shared";
import type { Db } from "../database/db";
import type { Env } from "../env";
import { confirmKeyboard, savedKeyboard } from "../bot/keyboards";
import { proposalText, savedText } from "../bot/views";
import { hmacHex, newId, randomToken, sha256Hex } from "../utils/crypto";
import { AppError, notFound } from "../utils/errors";
import { errorFields, type Logger } from "../utils/logger";
import { bold, esc, italic } from "../utils/telegramHtml";
import { afterSaveHint } from "./hints";
import { listCategories } from "./categories";
import { aiParseTransactions, redactSensitive, type AiDeps } from "./gemini";
import { createPending, learnedCategories, saveProposalsNow, type Proposal } from "./intake";
import { refsFrom, updateTransaction, type TxDto } from "./ledger";
import { sendTelegramHtml } from "./telegramApi";
import { listWallets, pickWallet } from "./wallets";

/**
 * Notifications forwarded by the phone (an iOS Shortcut). They only ever become a proposal that the
 * owner confirms in Telegram, exactly like a typed message; nothing reaches the ledger by itself.
 */

/** The same text again within this window is a retry of the same notification, not a new payment. */
export const DUPLICATE_WINDOW_MS = 2 * 60_000;
/** The person may be busy: a proposal made from a notification stays open for a day. */
export const PROPOSAL_TTL_MS = 24 * 3600_000;

const hashToken = (secret: string, token: string) => hmacHex(secret, token);

/** One token per user: creating a new one revokes the old one. The token is shown once, never stored. */
export async function createIngestToken(db: Db, secret: string, userId: string): Promise<string> {
  const token = randomToken(32);
  await db.batch([
    db.stmt(`DELETE FROM ingest_tokens WHERE user_id = ?`, userId),
    db.stmt(
      `INSERT INTO ingest_tokens (id, user_id, token_hash, created_at) VALUES (?, ?, ?, ?)`,
      newId(),
      userId,
      await hashToken(secret, token),
      Date.now(),
    ),
  ]);
  return token;
}

export const revokeIngestToken = (db: Db, userId: string) =>
  db.run(`DELETE FROM ingest_tokens WHERE user_id = ?`, userId);

export interface IngestUser {
  id: string;
  telegramId: number;
  timezone: string;
  status: string;
}

export async function resolveIngestToken(db: Db, secret: string, token: string): Promise<IngestUser | null> {
  if (!token || token.length > 200) return null;
  const row = await db.first<{
    id: string;
    last_used_at: number | null;
    user_id: string;
    telegram_id: number;
    status: string;
    timezone: string | null;
  }>(
    `SELECT t.id, t.last_used_at, u.id AS user_id, u.telegram_id, u.status, s.timezone
     FROM ingest_tokens t JOIN users u ON u.id = t.user_id LEFT JOIN user_settings s ON s.user_id = u.id
     WHERE t.token_hash = ?`,
    await hashToken(secret, token),
  );
  if (!row) return null;
  const now = Date.now();
  if (!row.last_used_at || now - row.last_used_at > 600_000)
    await db.run(`UPDATE ingest_tokens SET last_used_at = ? WHERE id = ?`, now, row.id);
  return {
    id: row.user_id,
    telegramId: row.telegram_id,
    timezone: row.timezone ?? "Asia/Ho_Chi_Minh",
    status: row.status,
  };
}

export type IngestStatus = "saved" | "queued" | "ignored" | "duplicate" | "unreadable";

export interface IngestInput {
  app: string;
  title: string;
  message: string;
}

/** Which wallet a notification belongs to, from the app that showed it. */
export function walletHintForApp(app: string): string | null {
  const a = stripDiacritics(app.toLowerCase());
  for (const e of ["momo", "zalopay", "vnpay", "shopeepay"]) if (a.includes(e)) return e;
  return a.trim() ? "bank" : null;
}

/** Words that say money moves between the owner's own wallets (asked about, never guessed). */
const TOP_UP_RE = /(?<![a-z])(nap (?:tien )?(?:vao )?vi|rut tien)(?![a-z])/;
/** "You have a new notification": nothing in it to read, so nothing worth bothering the owner with. */
const GENERIC_NOTICE_RE = /(?<![a-z])(?:co|nhan duoc)\s+(?:\d+\s+)?thong bao moi(?![a-z])/;
/** Another notification with the same amount this soon is probably the other end of the same payment. */
export const SAME_PAYMENT_WINDOW_MS = 5 * 60_000;

/** MoMo pulling money from the linked bank account shows up in the bank as "…MOMO…CashIn". */
const CASH_IN_RE = /(?<![a-z])(cash ?in|top ?up)(?![a-z])/;
const EWALLET_RE = /(?<![a-z])(momo|zalopay|vnpay|shopeepay)(?![a-z])/;
const EWALLET_NAME: Record<string, string> = {
  momo: "MoMo",
  zalopay: "ZaloPay",
  vnpay: "VNPay",
  shopeepay: "ShopeePay",
};

/**
 * A bank debit that names an e-wallet: you paid in MoMo and MoMo took the money from your bank. The money
 * left the BANK, so it is an expense there, not a top-up of the e-wallet (a pay-later MoMo wallet is never
 * topped up this way). A real top-up shows up as MoMo's own "money in" notice, which is asked about.
 */
function paidThroughEwallet(plain: string, appHint: string | null): string | null {
  if (appHint !== "bank") return null;
  return plain.match(EWALLET_RE)?.[1] ?? null;
}

/**
 * The same payment already saved from the other app's notification in the last 10 minutes: an expense of
 * this amount in a wallet of the given type ("bank" when MoMo reports second, "ewallet" when the bank does).
 */
async function twinPayment(db: Db, userId: string, amount: number, now: number, walletType: "bank" | "ewallet") {
  return db.first<{ id: string; title: string; wallet_name: string }>(
    `SELECT t.id, t.title, w.name AS wallet_name FROM transactions t JOIN wallets w ON w.id = t.wallet_id
     WHERE t.user_id = ? AND t.source = 'notification' AND t.type = 'expense' AND t.amount = ? AND t.created_at > ?
       AND t.deleted_at IS NULL AND w.type = ?
     ORDER BY t.created_at DESC LIMIT 1`,
    userId,
    amount,
    now - 10 * 60_000,
    walletType,
  );
}

/** You typed "ăn trưa 30k" a moment ago and now the bank reports 30k: most likely the same payment. */
async function typedTwin(db: Db, userId: string, kind: string, amount: number, now: number) {
  return db.first<{ title: string; created_at: number }>(
    `SELECT title, created_at FROM transactions
     WHERE user_id = ? AND source IN ('bot','miniapp','web') AND type = ? AND amount = ? AND created_at > ? AND deleted_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    userId,
    kind,
    amount,
    now - 30 * 60_000,
  );
}

function suspectsWalletMove(plain: string): boolean {
  return TOP_UP_RE.test(plain);
}

async function hasSameAmountNearby(db: Db, userId: string, amount: number, now: number): Promise<boolean> {
  const since = now - SAME_PAYMENT_WINDOW_MS;
  const [pending, saved] = await Promise.all([
    db.first(
      `SELECT 1 AS x FROM pending_transactions
       WHERE user_id = ? AND source IN ('notification','ai') AND created_at > ? AND payload LIKE ? LIMIT 1`,
      userId,
      since,
      `%"amount":${amount},%`,
    ),
    db.first(
      `SELECT 1 AS x FROM transactions
       WHERE user_id = ? AND source = 'notification' AND created_at > ? AND amount = ? AND deleted_at IS NULL LIMIT 1`,
      userId,
      since,
      amount,
    ),
  ]);
  return !!(pending || saved);
}

/** The message the owner sees; redrawn after a category tap, so it is built from the stored proposal alone. */
export function proposalMessage(p: Proposal, today: string): string {
  const { head = "", foot = "" } = p.frame ?? {};
  return `${head ? `${head}\n\n` : ""}${proposalText([p], today)}${foot}`;
}

const SKIPPED_KEPT = 20;

/** Titles the bot makes up when the notification names no purpose. */
const GENERIC_TITLES = new Set([
  "Thanh toán",
  "Nhận tiền",
  ...Object.values(EWALLET_NAME).map((n) => `Thanh toán qua ${n}`),
]);

/** The kind of a notification: the app plus its first words without digits ("MB nâng cấp hệ thống…"). */
function noticeKey(app: string, text: string): string {
  const words = stripDiacritics(text.toLowerCase())
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4);
  return `${stripDiacritics(app.toLowerCase()).trim().slice(0, 30)}|${words.join(" ")}`;
}

async function rememberSkipped(db: Db, userId: string, app: string, text: string, key: string): Promise<void> {
  await db.batch([
    db.stmt(
      `INSERT INTO skipped_notifications (user_id, app, excerpt, key, created_at) VALUES (?1, ?2, ?3, ?4, ?5)`,
      userId,
      app.trim().slice(0, 30),
      excerptOf(text),
      key,
      Date.now(),
    ),
    db.stmt(
      `DELETE FROM skipped_notifications WHERE user_id = ?1 AND id NOT IN
         (SELECT id FROM skipped_notifications WHERE user_id = ?1 ORDER BY id DESC LIMIT ?2)`,
      userId,
      SKIPPED_KEPT,
    ),
  ]);
}

export interface SkippedNotification {
  id: number;
  app: string;
  excerpt: string;
  createdAt: number;
}

const toSkipped = (r: { id: number; app: string; excerpt: string; created_at: number }): SkippedNotification => ({
  id: r.id,
  app: r.app,
  excerpt: r.excerpt,
  createdAt: r.created_at,
});

export async function listSkipped(db: Db, userId: string, limit = 10): Promise<SkippedNotification[]> {
  const rows = await db.all<{ id: number; app: string; excerpt: string; created_at: number }>(
    `SELECT id, app, excerpt, created_at FROM skipped_notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?`,
    userId,
    limit,
  );
  return rows.map(toSkipped);
}

/** "Not an ad": from now on this kind of notification is asked about instead of skipped. */
export async function allowSkipped(db: Db, userId: string, id: number): Promise<SkippedNotification> {
  const r = await db.first<{ id: number; app: string; excerpt: string; key: string; created_at: number }>(
    `SELECT id, app, excerpt, key, created_at FROM skipped_notifications WHERE id = ? AND user_id = ?`,
    id,
    userId,
  );
  if (!r) throw notFound("Thông báo này không còn trong danh sách.");
  await db.batch([
    db.stmt(
      `INSERT OR IGNORE INTO allowed_notifications (user_id, key, created_at) VALUES (?, ?, ?)`,
      userId,
      r.key,
      Date.now(),
    ),
    db.stmt(`DELETE FROM skipped_notifications WHERE user_id = ? AND key = ?`, userId, r.key),
  ]);
  return toSkipped(r);
}

/** A short, masked piece of the original text so the owner can check the bot read it right. */
function excerptOf(text: string): string {
  const shown = redactSensitive(text).replace(/\s+/g, " ").trim();
  return shown.length > 160 ? `${shown.slice(0, 157)}…` : shown;
}

export async function handleNotification(
  db: Db,
  env: Env,
  log: Logger,
  user: IngestUser,
  input: IngestInput,
  deps: AiDeps & { send?: typeof sendTelegramHtml } = {},
): Promise<IngestStatus> {
  const text = `${input.title}\n${input.message}`.trim().slice(0, 1500);
  if (!text || looksLikeOtp(text)) return "ignored";
  const plainText = stripDiacritics(text.toLowerCase());
  const rules = parseBankNotification(text);
  if (GENERIC_NOTICE_RE.test(plainText) && !rules.amount) return "ignored";
  // advertising from the app: nothing to record, nothing to ask about, no AI quota spent.
  // It is kept for a week so the owner can see what was skipped (/skipped).
  const promo = !rules.kind && looksPromotional(text);
  // No amount and nothing that sounds like an account movement: probably a notice. The AI gets one look
  // (if it is on); when it finds no transaction either, the notice is skipped instead of asked about.
  const notice = !rules.amount && !looksLikeTransaction(text);
  // Only these two can be skipped, so only then is the owner's "not an ad" list worth a read.
  const key = noticeKey(input.app, text);
  const allowed =
    (promo || notice) &&
    !!(await db.first(`SELECT 1 FROM allowed_notifications WHERE user_id = ? AND key = ?`, user.id, key));
  if (promo && !allowed) {
    await rememberSkipped(db, user.id, input.app, text, key);
    return "ignored";
  }
  const noticeLike = notice && !allowed;
  const send = deps.send ?? sendTelegramHtml;
  const now = Date.now();

  const fingerprint = await sha256Hex(
    `${stripDiacritics(input.app.toLowerCase())}|${text.toLowerCase().replace(/\s+/g, " ")}`,
  );
  const claimed = await db.run(
    `INSERT INTO ingest_events (user_id, fingerprint, created_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (user_id, fingerprint) DO UPDATE SET created_at = ?3 WHERE ingest_events.created_at < ?4`,
    user.id,
    fingerprint,
    now,
    now - DUPLICATE_WINDOW_MS,
  );
  if (!claimed) return "duplicate";

  const today = toLocalDate(now, user.timezone);
  const [wallets, categories] = await Promise.all([listWallets(db, user.id), listCategories(db, user.id, false)]);
  const hint = walletHintForApp(input.app);
  let read = rules;
  let wallet = hint ? pickWallet(wallets, hint) : null;
  let usedAi = false;

  if (!read.kind || !read.amount) {
    // The rules were not sure: let the AI try if the owner turned it on. Never guess money without it.
    const ai = await db.first<{ ai_enabled: number }>(
      `SELECT ai_enabled FROM user_settings WHERE user_id = ?`,
      user.id,
    );
    if (ai?.ai_enabled) {
      const r = await aiParseTransactions(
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
      const item = r.ok ? r.items.find((i) => i.kind !== "transfer") : undefined;
      if (item && (item.kind === "income" || item.kind === "expense")) {
        read = { kind: item.kind, amount: item.amount, title: item.title, categoryKey: item.categoryKey ?? null };
        usedAi = true;
        // the app tells the wallet more reliably than words in the text
        wallet = wallet ?? (item.walletHint ? pickWallet(wallets, item.walletHint) : null);
      }
    }
  }

  const chatId = user.telegramId;
  if (!read.kind || !read.amount) {
    if (noticeLike) {
      await rememberSkipped(db, user.id, input.app, text, key);
      return "ignored";
    }
    await send(env, chatId, unreadableText(input, text), undefined, deps.fetchFn).catch((e) =>
      log.warn("ingest: could not tell the owner", errorFields(e)),
    );
    return "unreadable";
  }
  if (hint && !wallet) {
    // never book a MoMo payment into some other wallet because the right one does not exist
    const missing = `${bold("Chưa có ví cho thông báo này")}\n\nThông báo từ ${esc(input.app.trim().slice(0, 30))} nhưng bạn chưa có ví phù hợp. Tạo ví trong Dashboard → Ví, rồi gửi lại hoặc nhập tay: ${esc(read.title)} ${read.amount.toLocaleString("vi-VN")}đ.`;
    await send(env, chatId, missing, undefined, deps.fetchFn).catch((e) =>
      log.warn("ingest: could not tell the owner", errorFields(e)),
    );
    return "unreadable";
  }
  wallet = wallet ?? pickWallet(wallets, null);
  if (!wallet) return "unreadable";
  const via = read.kind === "expense" ? paidThroughEwallet(plainText, hint) : null;
  if (read.kind === "expense" && hint && hint !== "bank") {
    // MoMo telling about a payment the bank already reported (MoMo took the money from the bank)
    if (await twinPayment(db, user.id, read.amount, now, "bank")) return "ignored";
  } else if (via) {
    // MoMo reported first and it went into the MoMo wallet, but the money really left the bank: move it
    const t = await twinPayment(db, user.id, read.amount, now, "ewallet");
    const moved =
      t &&
      (await updateTransaction(db, user.id, t.id, { walletId: wallet.id }, { source: "notification" }).then(
        () => true,
        (e) => (log.warn("ingest: could not move the e-wallet payment", errorFields(e)), false),
      ));
    if (t && moved) {
      const msg =
        `${bold(`Đã chuyển sang ${esc(wallet.name)}`)}\n` +
        `“${esc(t.title)}” ${read.amount.toLocaleString("vi-VN")}đ vừa ghi ở ${esc(t.wallet_name)}, nhưng ngân hàng báo tiền trừ từ ${esc(wallet.name)} nên mình sửa lại.`;
      await send(env, chatId, msg, undefined, deps.fetchFn).catch((e) =>
        log.warn("ingest: could not tell the owner", errorFields(e)),
      );
      return "saved";
    }
  }

  // "MOMO 0123 CashIn" says nothing useful; what happened is a payment made in MoMo
  const title = via && CASH_IN_RE.test(plainText) ? `Thanh toán qua ${EWALLET_NAME[via]}` : read.title;
  // "Thanh toán" or "Nhận tiền" can be anything, so what the owner chose last time says nothing about this one
  const generic = GENERIC_TITLES.has(title);
  const learned = generic
    ? new Map()
    : await learnedCategories(db, user.id, [{ kind: read.kind, title, categoryKey: read.categoryKey }], categories);
  const knownCategory =
    learned.get(`${read.kind}|${title}`) ??
    categories.find((c) => c.key === read.categoryKey && c.kind === read.kind && !c.key?.startsWith("other_")) ??
    null;
  const category =
    knownCategory ??
    categories.find((c) => c.key === read.categoryKey && c.kind === read.kind) ??
    categories.find((c) => c.key === (read.kind === "income" ? "other_income" : "other_expense")) ??
    null;
  const proposal: Proposal = {
    type: read.kind,
    amount: read.amount,
    title,
    walletId: wallet.id,
    walletName: wallet.name,
    toWalletId: null,
    toWalletName: null,
    categoryId: category?.id ?? null,
    categoryName: category?.name ?? null,
    occurredAt: now,
    date: today,
  };
  const [sameNearby, typed] = await Promise.all([
    hasSameAmountNearby(db, user.id, read.amount, now),
    typedTwin(db, user.id, read.kind, read.amount, now),
  ]);
  const walletMove = suspectsWalletMove(plainText);
  const foot =
    `\n\n${italic(`“${excerptOf(text)}”`)}` +
    (typed
      ? `\n\n${italic(`⚠️ Bạn vừa ghi tay “${typed.title}” ${read.amount.toLocaleString("vi-VN")}đ lúc ${hhmm(typed.created_at, user.timezone)}. Nếu là cùng một khoản thì bấm Hủy.`)}`
      : "") +
    (sameNearby
      ? `\n\n${italic("⚠️ Vừa có thông báo khác cùng số tiền. Nếu là một khoản (ví dụ MoMo trả ra ngân hàng) thì chỉ Lưu một lần.")}`
      : "") +
    (walletMove
      ? `\n\n${italic("Nếu đây là chuyển tiền giữa các ví của bạn, hãy Hủy và dùng /transfer để khỏi tính thành chi hoặc thu.")}`
      : "") +
    (knownCategory ? "" : `\n\n${italic("Chạm một mục để lưu luôn, hoặc bấm Lưu để cho vào Khác.")}`);
  const head = `${italic(`Từ thông báo ${input.app.trim().slice(0, 30) || "ngân hàng"}`)}${usedAi ? " (AI đọc)" : ""}`;
  proposal.frame = { head, foot };
  const suspicious = sameNearby || walletMove || !!typed;
  // Clear notifications are saved right away; the owner only taps if something is wrong. Anything that
  // could double count (the same payment seen by two apps, a move between own wallets) or that the AI
  // had to guess still waits for a tap.
  // A category nobody knows (it would land in "Khác") is asked about, not guessed.
  if (!usedAi && !suspicious && knownCategory) {
    let saved: TxDto | undefined;
    try {
      saved = (await saveProposalsNow(db, user.id, [proposal], "notification", { refs: refsFrom(wallets, categories) }))
        .saved[0];
    } catch (e) {
      // e.g. a wallet that may not go negative: fall back to asking
      log.warn("ingest: could not save directly, asking instead", errorFields(e));
    }
    if (saved) {
      const quick =
        saved.type === "income" || saved.type === "expense"
          ? { type: saved.type, selectedId: saved.categoryId, categories, walletId: saved.walletId, wallets }
          : undefined;
      await send(
        env,
        chatId,
        savedText(
          saved,
          user.timezone,
          input.app.trim().slice(0, 30),
          await afterSaveHint(db, user.id, user.timezone, saved).catch(() => ""),
        ),
        savedKeyboard(saved.id, quick).inline_keyboard,
        deps.fetchFn,
      ).catch((e) => log.warn("ingest: saved but could not tell the owner", errorFields(e)));
      return "saved";
    }
  }
  const pendingId = await createPending(db, user.id, [proposal], usedAi ? "ai" : "notification", PROPOSAL_TTL_MS);
  const html = proposalMessage(proposal, today);
  const keyboard = confirmKeyboard(pendingId, {
    type: read.kind,
    selectedId: knownCategory ? proposal.categoryId : null,
    categories,
    walletId: proposal.walletId,
    wallets,
  }).inline_keyboard;
  try {
    await send(env, chatId, html, keyboard, deps.fetchFn);
  } catch (e) {
    // The owner never saw it: undo the claim so the phone's retry is processed, not dropped as a duplicate.
    log.warn("ingest: could not send the proposal", errorFields(e));
    await db.batch([
      db.stmt(`DELETE FROM pending_transactions WHERE id = ? AND user_id = ?`, pendingId, user.id),
      db.stmt(`DELETE FROM ingest_events WHERE user_id = ? AND fingerprint = ?`, user.id, fingerprint),
    ]);
    throw new AppError("UPSTREAM_UNAVAILABLE");
  }
  return "queued";
}

const hhmm = (ms: number, tz: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(ms);

/** Shown to the owner when nothing could be read, so they can see (and share) the real format. */
function unreadableText(input: IngestInput, text: string): string {
  const shown = redactSensitive(text).replace(/\s+/g, " ").slice(0, 300);
  return (
    `${bold("Mình chưa đọc được thông báo này")}\n${italic(input.app.trim().slice(0, 30) || "không rõ ứng dụng")}\n\n` +
    `${esc(shown)}\n\nHãy nhập tay giao dịch, ví dụ “cà phê 25k”. ` +
    `Nếu thông báo nào cũng không đọc được, gửi mẫu này (đã che số tài khoản) cho người cài đặt bot.`
  );
}
