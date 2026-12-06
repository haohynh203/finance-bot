import { InlineKeyboard, Keyboard } from "grammy";

export const MENU = {
  overview: "Tổng quan",
  income: "Thu",
  expense: "Chi",
  transfer: "Chuyển",
  wallets: "Ví",
  history: "Giao dịch",
  budget: "Ngân sách",
  saving: "Tiết kiệm",
  subs: "Định kỳ",
  debt: "Sổ nợ",
  stats: "Thống kê",
  settings: "Cài đặt",
} as const;

/** Labels of buttons no longer on the keyboard, still understood when a phone shows an old keyboard. */
export const OLD_MENU = { dashboard: "Dashboard" } as const;

/**
 * Daily actions first, then planning, then reports and settings. The Mini App is opened from Telegram's
 * own menu button next to the text field, so it needs no key here.
 */
export function mainKeyboard() {
  return new Keyboard()
    .text(MENU.expense)
    .text(MENU.income)
    .text(MENU.transfer)
    .row()
    .text(MENU.overview)
    .text(MENU.wallets)
    .text(MENU.history)
    .row()
    .text(MENU.budget)
    .text(MENU.saving)
    .text(MENU.subs)
    .row()
    .text(MENU.debt)
    .text(MENU.stats)
    .text(MENU.settings)
    .resized()
    .persistent();
}

export function navRow(kb: InlineKeyboard, back = true) {
  kb.row();
  if (back) kb.text("Quay lại", "nav:back");
  return kb.text("Hủy", "nav:cancel");
}

export function pickList(items: Array<{ id: string; label: string }>, prefix: string, perRow = 2) {
  const kb = new InlineKeyboard();
  items.forEach((it, i) => {
    kb.text(it.label, `${prefix}:${it.id}`);
    if (i % perRow === perRow - 1) kb.row();
  });
  return kb;
}

/** The few categories worth one tap, in order; anything else is changed later in the Dashboard. */
const QUICK_CATEGORIES: Record<"income" | "expense", string[]> = {
  expense: ["food", "transport", "shopping", "bills", "other_expense"],
  income: ["salary", "bonus", "gift", "other_income"],
};

export interface QuickCategories {
  type: "income" | "expense";
  selectedId: string | null;
  categories: Array<{ id: string; key: string | null; name: string }>;
  /** With two or more wallets, a row to pick where the money moved (the rules can guess wrong). */
  walletId?: string | null;
  wallets?: Array<{ id: string; name: string }>;
}

/** Callback data is limited to 64 bytes, so a wallet is named by the start of its id. */
export const WALLET_TAG_LENGTH = 8;

/** Category and wallet rows; `prefix` says what a tap does ("cat"/"wal" before saving, "ecat"/"ewal" after). */
function quickRows(kb: InlineKeyboard, id: string, quick: QuickCategories, prefix: "" | "e") {
  let n = 0;
  // Nothing chosen yet: one tap on a category saves it ("qcat"); the wallet row keeps its own prefix.
  const catPrefix = prefix === "" && needsCategory(quick) ? "q" : prefix;
  // a category outside the quick list (e.g. "Giáo dục") stays visible as the ticked choice
  const current = quick.categories.find((c) => c.id === quick.selectedId);
  if (current?.key && !QUICK_CATEGORIES[quick.type].includes(current.key)) {
    kb.text(`✓ ${current.name}`, `${catPrefix}cat:${id}:${current.key}`);
    n++;
  }
  for (const key of QUICK_CATEGORIES[quick.type]) {
    const c = quick.categories.find((x) => x.key === key);
    if (!c) continue;
    kb.text(c.id === quick.selectedId ? `✓ ${c.name}` : c.name, `${catPrefix}cat:${id}:${key}`);
    if (++n % 3 === 0) kb.row();
  }
  if (n % 3 !== 0) kb.row();
  const wallets = quick.wallets ?? [];
  if (wallets.length > 1) {
    wallets.slice(0, 4).forEach((w, i) => {
      kb.text(
        w.id === quick.walletId ? `✓ ${w.name}` : w.name,
        `${prefix}wal:${id}:${w.id.slice(0, WALLET_TAG_LENGTH)}`,
      );
      if (i % 2 === 1) kb.row();
    });
    kb.row();
  }
}

export function confirmKeyboard(pendingId: string, quick?: QuickCategories) {
  const kb = new InlineKeyboard();
  if (quick) quickRows(kb, pendingId, quick, "");
  return kb.text("Lưu", `ok:${pendingId}`).text("Hủy", `no:${pendingId}`);
}

/** Filed under "Khác" (or nothing): the rules did not know, so the category buttons are shown straight away. */
export function needsCategory(quick: QuickCategories): boolean {
  const c = quick.categories.find((x) => x.id === quick.selectedId);
  return !c || c.key === "other_expense" || c.key === "other_income";
}

/**
 * Under a transaction that was already saved. Closed, it is one "Sửa" button so the chat stays clean;
 * opened, it offers one-tap fixes for category and wallet, undo, and "Xong" to fold it away again.
 */
export function savedKeyboard(txId: string, quick?: QuickCategories, open = false) {
  const kb = new InlineKeyboard();
  if (!quick) return kb.text("Hoàn tác", `del:${txId}`);
  if (!open) return kb.text("Sửa", `edit:${txId}`);
  quickRows(kb, txId, quick, "e");
  return kb.text("Hoàn tác", `del:${txId}`).text("Xong", `fin:${txId}`);
}
