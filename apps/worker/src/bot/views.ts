import { addDays, diffDays, formatVnd, periodRange, toLocalDate, type Period } from "@finance/shared";
import { InlineKeyboard } from "grammy";
import { reportText } from "../cron/messages";
import type { Db } from "../database/db";
import { listBudgets } from "../services/budgets";
import { debtTotals, listDebts } from "../services/debts";
import { listSkipped } from "../services/ingest";
import { listOpenPending, type Proposal } from "../services/intake";
import { listTransactions, type TxDto } from "../services/ledger";
import { buildReport, summary, totalBalance } from "../services/reports";
import { listGoals } from "../services/savings";
import { listSubscriptions } from "../services/subscriptions";
import type { UserRecord } from "../services/users";
import { listWallets } from "../services/wallets";
import { bold, esc, formatNotice, italic, progressBar } from "../utils/telegramHtml";

/** Read-only views shared by commands and menu buttons. `text` is Telegram HTML. */
export interface View {
  text: string;
  keyboard?: InlineKeyboard;
}

const SEPARATOR = "\n\n";

const budgetLight = (percent: number) => (percent >= 100 ? "🔴" : percent >= 80 ? "🟡" : "🟢");
const shortDate = (date: string) => `${date.slice(8)}/${date.slice(5, 7)}`;

function dayLabel(date: string, today: string): string {
  if (date === today) return "Hôm nay";
  if (date === addDays(today, -1)) return "Hôm qua";
  return shortDate(date);
}

interface Entry {
  type: TxDto["type"];
  amount: number;
}

const isMoneyIn = (e: Entry) => e.type === "income" || e.type === "refund" || (e.type === "adjustment" && e.amount > 0);

const dot = (e: Entry) => (e.type === "transfer" || e.type === "adjustment" ? "⚪" : isMoneyIn(e) ? "🟢" : "🔴");

function signedAmount(e: Entry): string {
  if (e.type === "transfer") return formatVnd(e.amount);
  return formatVnd(e.type === "expense" ? -e.amount : e.amount, { sign: true });
}

/** Two lines: amount and title, then where it happened. */
export function txLine(t: TxDto): string {
  const wallet = t.type === "transfer" ? `${t.walletName} → ${t.toWalletName}` : (t.walletName ?? "");
  const detail = [t.categoryName, wallet].filter(Boolean).join(" · ");
  return `${dot(t)} ${bold(signedAmount(t))}  ${esc(t.title || t.categoryName || "Giao dịch")}\n      ${italic(detail)}`;
}

/** Transactions grouped under one heading per local day. */
export function ledgerText(items: TxDto[], tz: string): string {
  const today = toLocalDate(Date.now(), tz);
  const days = new Map<string, TxDto[]>();
  for (const t of items) {
    const day = toLocalDate(t.occurredAt, tz);
    days.set(day, [...(days.get(day) ?? []), t]);
  }
  return [...days]
    .map(([day, list]) => `${bold(dayLabel(day, today))}\n${list.map(txLine).join("\n")}`)
    .join(SEPARATOR);
}

/** Message under a transaction saved without asking (from a phone notification). */
export function savedText(tx: TxDto, tz: string, app?: string, extra?: string, foot?: string): string {
  const from = app ? ` từ thông báo ${app}` : "";
  const after = extra ? `\n\n${extra}` : "";
  return `${bold(`Đã ghi${from}`)}\n\n${ledgerText([tx], tz)}${after}\n\n${foot ?? italic("Chưa đúng? Chạm nút bên dưới để sửa.")}`;
}

export function proposalText(list: Proposal[], today: string): string {
  const lines = list.map((p) => {
    const kind = { income: "Thu", expense: "Chi", transfer: "Chuyển" }[p.type];
    const wallet = p.toWalletName ? `${p.walletName} → ${p.toWalletName}` : p.walletName;
    const detail = [p.categoryName, wallet, dayLabel(p.date, today)].filter(Boolean).join(" · ");
    return `${dot(p)} ${bold(`${kind} ${formatVnd(p.amount)}`)}  ${esc(p.title)}\n      ${italic(detail)}`;
  });
  return `${bold("Kiểm tra trước khi lưu")}\n\n${lines.join("\n")}`;
}

/** The hub: money now, this month, and what needs attention (debts, bills due soon, entries waiting). */
export async function overviewView(db: Db, user: UserRecord): Promise<View> {
  const month = periodRange("month", Date.now(), user.timezone);
  const [balance, s, debts, subs, waiting] = await Promise.all([
    totalBalance(db, user.id),
    summary(db, user.id, month.start, month.end),
    listDebts(db, user.id, user.timezone),
    listSubscriptions(db, user.id, user.timezone),
    listOpenPending(db, user.id, 20),
  ]);
  const max = Math.max(s.income, s.expense, 1);
  const blocks = [
    `${bold("Tổng quan")}\nTổng số dư\n${bold(formatVnd(balance))}`,
    `${bold(`Tháng ${Number(month.from.slice(5, 7))}`)}\n` +
      `🟢 Thu  ${formatVnd(s.income)}\n<code>${progressBar((s.income * 100) / max)}</code>\n` +
      `🔴 Chi  ${formatVnd(s.expense)}\n<code>${progressBar((s.expense * 100) / max)}</code>\n` +
      `Còn lại trong tháng: ${bold(formatVnd(s.net, { sign: true }))}`,
  ];
  const notes: string[] = [];
  const t = debtTotals(debts);
  if (t.owedToMe || t.iOwe) {
    const parts = [
      t.owedToMe ? `người khác nợ bạn ${formatVnd(t.owedToMe)}` : "",
      t.iOwe ? `bạn nợ ${formatVnd(t.iOwe)}` : "",
    ].filter(Boolean);
    notes.push(`Sổ nợ: ${parts.join(", ")} (/debt)`);
  }
  const soon = subs.filter((x) => x.status === "active" && x.daysUntilDue <= 7).slice(0, 3);
  for (const x of soon) notes.push(`${esc(x.name)} ${formatVnd(x.amount)}, ${dueText(x.daysUntilDue)}`);
  if (waiting.length) notes.push(`${waiting.length} khoản đang chờ bạn xác nhận (/pending)`);
  if (notes.length) blocks.push(notes.join("\n"));
  return { text: blocks.join(SEPARATOR) };
}

export async function balanceView(db: Db, user: UserRecord): Promise<View> {
  const [wallets, total] = await Promise.all([listWallets(db, user.id), totalBalance(db, user.id)]);
  const lines = wallets.map((w) => {
    const flags = w.includeInTotal ? "" : " (không tính tổng)";
    return `${esc(w.name)}${flags}\n      ${bold(formatVnd(w.balance))}`;
  });
  return { text: `${bold("Ví của tôi")}\n\n${lines.join("\n")}\n\nTổng tài sản: ${bold(formatVnd(total))}` };
}

export async function periodView(db: Db, user: UserRecord, period: Period, heading: string): Promise<View> {
  const range = periodRange(period, Date.now(), user.timezone);
  const report = await buildReport(db, user.id, range, user.timezone);
  return { text: formatNotice(`${heading}\n\n${reportText(report)}`) };
}

/** "How am I doing today": what went out and in, budgets with room left per day, the latest entries. */
export async function todayView(db: Db, user: UserRecord): Promise<View> {
  const now = Date.now();
  const range = periodRange("today", now, user.timezone);
  const [s, recent, budgets] = await Promise.all([
    summary(db, user.id, range.start, range.end),
    listTransactions(db, user.id, {
      page: 1,
      pageSize: 5,
      sort: "occurred_at",
      order: "desc",
      start: range.start,
      end: range.end,
    }),
    listBudgets(db, user.id, user.timezone, now),
  ]);
  const day = shortDate(range.from);
  const blocks = [
    `${bold(`Hôm nay ${day}`)}\n🔴 Chi ${bold(formatVnd(s.expense))}  🟢 Thu ${bold(formatVnd(s.income))}\n${italic(`${s.count} khoản`)}`,
  ];
  const lines = [...budgets]
    .sort((a, b) => b.percent - a.percent)
    .slice(0, 3)
    .map((b) => {
      const light = budgetLight(b.percent);
      if (b.over) return `${light} ${esc(b.name)}: vượt ${formatVnd(-b.remaining)}`;
      const daysLeft = Math.max(1, diffDays(range.from, b.periodTo) + 1);
      const perDay = daysLeft > 1 ? `, ~${formatVnd(Math.floor(b.remaining / daysLeft))}/ngày` : "";
      return `${light} ${esc(b.name)}: còn ${formatVnd(b.remaining)} (${b.percent}%${perDay})`;
    });
  if (lines.length) blocks.push(`${bold("Ngân sách")}\n${lines.join("\n")}`);
  blocks.push(
    recent.items.length
      ? `${bold("Gần nhất")}\n${ledgerText(recent.items, user.timezone)}`
      : "Hôm nay chưa có khoản nào. Gõ ví dụ “cà phê 25k” để ghi.",
  );
  return { text: blocks.join(SEPARATOR) };
}

export async function historyView(db: Db, user: UserRecord, q?: string): Promise<View> {
  const filter = { page: 1, pageSize: 10, q, sort: "occurred_at", order: "desc" } as const;
  const { items, total } = await listTransactions(db, user.id, filter);
  if (!items.length) return { text: q ? `Không tìm thấy giao dịch nào khớp “${esc(q)}”.` : "Chưa có giao dịch nào." };
  const heading = q ? `Kết quả cho “${q}”` : "Giao dịch gần đây";
  return {
    text: `${bold(heading)}\n${italic(`${items.length} / ${total} giao dịch`)}\n\n${ledgerText(items, user.timezone)}`,
  };
}

export async function skippedView(db: Db, user: UserRecord): Promise<View> {
  const list = await listSkipped(db, user.id);
  if (!list.length)
    return {
      text: "Chưa có thông báo nào bị bỏ qua. Quảng cáo và thông báo hệ thống của app sẽ hiện ở đây trong 7 ngày.",
    };
  const when = new Intl.DateTimeFormat("vi-VN", {
    timeZone: user.timezone,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const blocks = list.map(
    (n, i) => `${i + 1}. ${bold(esc(n.app || "Không rõ app"))} ${italic(when.format(n.createdAt))}\n${esc(n.excerpt)}`,
  );
  const keyboard = new InlineKeyboard();
  list.forEach((n, i) => {
    keyboard.text(`${i + 1}. Không phải quảng cáo`, `sk:${n.id}`);
    if (i % 2 === 1) keyboard.row();
  });
  return {
    text: `${bold("Thông báo đã bỏ qua")}\n${italic("Không phải giao dịch nên bot không ghi. Bỏ nhầm thì chạm nút số tương ứng để lần sau bot hỏi bạn.")}\n\n${blocks.join(SEPARATOR)}`,
    keyboard,
  };
}

export async function budgetView(db: Db, user: UserRecord): Promise<View> {
  const list = await listBudgets(db, user.id, user.timezone);
  if (!list.length) return { text: "Bạn chưa có ngân sách. Tạo trong Dashboard → Ngân sách." };
  const blocks = list.map((b) => {
    const light = budgetLight(b.percent);
    const left = b.remaining < 0 ? `vượt ${formatVnd(-b.remaining)}` : `còn ${formatVnd(b.remaining)}`;
    return `${light} ${bold(b.name)}\n<code>${progressBar(b.percent)}</code> ${b.percent}%\n${formatVnd(b.spent)} / ${formatVnd(b.amount)}, ${left}`;
  });
  return { text: `${bold("Ngân sách")}\n\n${blocks.join(SEPARATOR)}` };
}

export async function savingView(db: Db, user: UserRecord): Promise<View> {
  const list = await listGoals(db, user.id);
  if (!list.length) return { text: "Bạn chưa có mục tiêu tiết kiệm. Tạo trong Dashboard → Tiết kiệm." };
  const blocks = list.map((g) => {
    const deadline = g.deadline ? `, hạn ${shortDate(g.deadline)}/${g.deadline.slice(0, 4)}` : "";
    return `${bold(g.name)}\n<code>${progressBar(g.percent)}</code> ${g.percent}%\n${formatVnd(g.savedAmount)} / ${formatVnd(g.targetAmount)}\nCòn thiếu ${formatVnd(g.remaining)}${deadline}`;
  });
  return { text: `${bold("Tiết kiệm")}\n\n${blocks.join(SEPARATOR)}` };
}

/** Callback data embeds the due date so an old button can never pay a later period. */
export const subButtons = (id: string, due: string, kb = new InlineKeyboard(), name = "") =>
  kb.text(`Đã trả ${name}`.trim(), `sp:${id}:${due}`).text("Bỏ qua kỳ", `ss:${id}:${due}`);

function dueText(daysUntilDue: number): string {
  if (daysUntilDue < 0) return `⚠️ quá hạn ${-daysUntilDue} ngày`;
  if (daysUntilDue === 0) return "đến hạn hôm nay";
  return `còn ${daysUntilDue} ngày`;
}

export async function subscriptionView(db: Db, user: UserRecord): Promise<View> {
  const list = await listSubscriptions(db, user.id, user.timezone);
  if (!list.length) return { text: "Chưa có thanh toán định kỳ. Tạo trong Dashboard → Thanh toán định kỳ." };
  const keyboard = new InlineKeyboard();
  for (const s of list.filter((x) => x.status === "active" && x.daysUntilDue <= 7).slice(0, 5)) {
    subButtons(s.id, s.nextDueDate, keyboard, s.name.slice(0, 20)).row();
  }
  const blocks = list.map((s) => {
    const when = s.status === "paused" ? "tạm dừng" : dueText(s.daysUntilDue);
    return `${bold(s.name)}  ${formatVnd(s.amount)}\n      ${italic(`${shortDate(s.nextDueDate)}, ${when}`)}`;
  });
  return { text: `${bold("Thanh toán định kỳ")}\n\n${blocks.join("\n")}`, keyboard };
}
