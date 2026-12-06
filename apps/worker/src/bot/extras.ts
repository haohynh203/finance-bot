import {
  formatVnd,
  guessCategory,
  parseGoalDeposit,
  parseGoalText,
  parseSubText,
  personKey,
  stripDiacritics,
  toLocalDate,
  type ParsedDebt,
} from "@finance/shared";
import { InlineKeyboard } from "grammy";
import type { Db } from "../database/db";
import type { AuditCtx } from "../services/audit";
import { listCategories } from "../services/categories";
import { createDebt, debtTotals, findOpenDebt, listDebts, payDebt, type DebtDto } from "../services/debts";
import { contribute, createGoal, listGoals, type GoalDto } from "../services/savings";
import { createSubscription } from "../services/subscriptions";
import { AppError } from "../utils/errors";
import { bold, esc, italic, progressBar } from "../utils/telegramHtml";
import { listWallets } from "../services/wallets";
import type { View } from "./views";

const shortDate = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}`;

function dueLine(d: DebtDto): string {
  if (!d.dueDate || d.daysUntilDue === null) return "";
  if (d.daysUntilDue < 0) return `⚠️ quá hạn ${-d.daysUntilDue} ngày`;
  if (d.daysUntilDue === 0) return "hạn hôm nay";
  return `hạn ${shortDate(d.dueDate)} (còn ${d.daysUntilDue} ngày)`;
}

const owes = (d: DebtDto) => (d.direction === "lent" ? `${esc(d.person)} nợ bạn` : `Bạn nợ ${esc(d.person)}`);

const NOTE_ONLY = italic("Chỉ ghi vào sổ nợ để nhớ, số dư các ví không đổi.");

/**
 * A sentence about lending, borrowing or repaying. Returns null when it is not about a debt after all
 * (e.g. "trả tiền nhà 3tr" with nobody called "tiền nhà"), so the caller treats it as a normal entry.
 */
export async function handleDebtText(db: Db, ctx: AuditCtx, tz: string, d: ParsedDebt): Promise<View | null> {
  if (d.action === "lend" || d.action === "borrow") {
    const direction = d.action === "lend" ? "lent" : "borrowed";
    const debt = await createDebt(db, ctx, tz, {
      person: d.person,
      direction,
      amount: d.amount,
      dueDate: d.dueDate,
    });
    return debtView(debt);
  }
  const open = await findOpenDebt(db, ctx.userId, d.person, d.action === "repay_in" ? "lent" : "borrowed");
  if (!open) return null;
  const r = await payDebt(db, ctx, tz, open.id, { amount: d.amount });
  return paidView(r.debt, r.amount, r.paymentId);
}

export function debtView(debt: DebtDto): View {
  const due = dueLine(debt);
  return {
    text: `${bold(`Đã ghi: ${owes(debt)} ${formatVnd(debt.amount)}`)}` + (due ? `\n${due}` : "") + `\n\n${NOTE_ONLY}`,
    keyboard: new InlineKeyboard().text("Hoàn tác", `dbd:${debt.id}`).text("Sổ nợ", "dbl:"),
  };
}

export function paidView(debt: DebtDto, amount: number, paymentId: string): View {
  const who = debt.direction === "lent" ? `${esc(debt.person)} đã trả bạn` : `Bạn đã trả ${esc(debt.person)}`;
  const left =
    debt.status === "settled" ? "Đã trả hết." : `Còn nợ ${formatVnd(debt.remaining)} (${debt.percent}% đã trả).`;
  return {
    text: `${bold(`${who} ${formatVnd(amount)}`)}\n${left}\n\n${NOTE_ONLY}`,
    keyboard: new InlineKeyboard().text("Hoàn tác", `dbu:${paymentId}`).text("Sổ nợ", "dbl:"),
  };
}

export async function debtListView(db: Db, user: { id: string; timezone: string }): Promise<View> {
  const list = await listDebts(db, user.id, user.timezone);
  const help =
    "Ghi nợ bằng câu thường: “cho Nam mượn 500k”, “mượn Hùng 2tr hạn 15/12”, “Nam trả 200k”, “trả Hùng 1tr”.";
  if (!list.length) return { text: `${bold("Sổ nợ")}\n\nKhông có khoản nợ nào.\n\n${italic(help)}` };
  const t = debtTotals(list);
  const block = (dir: "lent" | "borrowed") =>
    list
      .filter((d) => d.direction === dir)
      .map((d) => {
        const due = dueLine(d);
        return `${bold(esc(d.person))}  ${formatVnd(d.remaining)}${d.paid ? ` / ${formatVnd(d.amount)}` : ""}${due ? `\n      ${italic(due)}` : ""}`;
      })
      .join("\n");
  const parts = [bold("Sổ nợ")];
  if (t.owedToMe) parts.push(`${bold(`Người khác nợ bạn: ${formatVnd(t.owedToMe)}`)}\n${block("lent")}`);
  if (t.iOwe) parts.push(`${bold(`Bạn đang nợ: ${formatVnd(t.iOwe)}`)}\n${block("borrowed")}`);
  parts.push(italic(help));
  const keyboard = new InlineKeyboard();
  for (const d of list.slice(0, 6))
    keyboard
      .text(
        d.direction === "lent" ? `${d.person.slice(0, 18)} trả hết` : `Đã trả ${d.person.slice(0, 18)}`,
        `dbp:${d.id}`,
      )
      .row();
  return { text: parts.join("\n\n"), keyboard };
}

function goalBlock(g: GoalDto): string {
  const deadline = g.deadline ? `, hạn ${shortDate(g.deadline)}/${g.deadline.slice(0, 4)}` : "";
  return `${bold(esc(g.name))}\n<code>${progressBar(g.percent)}</code> ${g.percent}%\n${formatVnd(g.savedAmount)} / ${formatVnd(g.targetAmount)}\nCòn thiếu ${formatVnd(g.remaining)}${deadline}`;
}

/** "/goal mua laptop 15tr hạn 31/3" creates; "/goal nạp 500k laptop" adds money. */
export async function goalFromText(db: Db, ctx: AuditCtx, tz: string, text: string): Promise<View | null> {
  const dep = parseGoalDeposit(text);
  if (dep) {
    const goals = (await listGoals(db, ctx.userId)).filter((g) => g.status === "active");
    const key = personKey(dep.goal);
    const match = dep.goal ? goals.filter((g) => personKey(g.name).includes(key)) : goals;
    if (match.length !== 1)
      throw new AppError(
        "VALIDATION_ERROR",
        goals.length
          ? `Chưa rõ mục tiêu nào. Ghi kèm tên, ví dụ “/goal nạp 500k ${goals[0]!.name}”.`
          : "Bạn chưa có mục tiêu. Tạo bằng “/goal mua laptop 15tr”.",
      );
    const g = await contribute(db, ctx, match[0]!.id, { amount: dep.amount, direction: dep.direction });
    const verb = dep.direction === "deposit" ? "Đã thêm" : "Đã rút";
    const done = g.percent >= 100 ? "\n\nĐã đạt mục tiêu!" : "";
    return { text: `${bold(`${verb} ${formatVnd(dep.amount)}`)}\n\n${goalBlock(g)}${done}` };
  }
  const f = parseGoalText(text, toLocalDate(Date.now(), tz));
  if (!f) return null;
  const g = await createGoal(db, ctx, tz, { name: f.name, targetAmount: f.amount, deadline: f.deadline });
  return {
    text:
      `${bold("Đã tạo mục tiêu")}\n\n${goalBlock(g)}\n\n` +
      italic(`Thêm tiền: “/goal nạp 500k ${g.name}”. Xem tất cả: /saving`),
  };
}

const CYCLE_TEXT = {
  weekly: "hằng tuần",
  monthly: "hằng tháng",
  quarterly: "hằng quý",
  yearly: "hằng năm",
  custom: "",
};

/** "/sub Netflix 260k ngày 5" (remind before due) or "... tự ghi" (record automatically on the day). */
export async function subFromText(db: Db, ctx: AuditCtx, tz: string, text: string): Promise<View | null> {
  const today = toLocalDate(Date.now(), tz);
  const f = parseSubText(text, today);
  if (!f) return null;
  const [wallets, categories] = await Promise.all([listWallets(db, ctx.userId), listCategories(db, ctx.userId, false)]);
  const wallet = wallets.find((w) => w.isDefault) ?? wallets[0];
  const key = guessCategory(stripDiacritics(f.name.toLowerCase()), "expense") ?? "bills";
  const category = categories.find((c) => c.key === key && c.kind === "expense");
  const s = await createSubscription(db, ctx, tz, {
    name: f.name,
    amount: f.amount,
    cycle: f.cycle,
    nextDueDate: f.nextDueDate,
    walletId: wallet?.id ?? null,
    categoryId: category?.id ?? null,
    autoRecord: f.autoRecord && !!wallet,
  });
  const days = s.daysUntilDue === 0 ? "hôm nay" : `còn ${s.daysUntilDue} ngày`;
  const how = s.autoRecord
    ? `Đến hạn mình tự ghi chi vào ví ${esc(wallet?.name ?? "")}.`
    : "Mình sẽ nhắc trước 7, 3, 1 ngày và đúng ngày.";
  const guess = f.guessedDate
    ? `\n${italic("Bạn chưa nói ngày nên mình đặt một kỳ sau hôm nay. Sửa bằng “ngày 5”.")}`
    : "";
  return {
    text:
      `${bold(`Đã thêm ${esc(s.name)} ${formatVnd(s.amount)}`)}\n` +
      `${CYCLE_TEXT[f.cycle]}, kỳ tới ${shortDate(s.nextDueDate)} (${days})${category ? `, ${esc(category.name)}` : ""}\n\n${how}${guess}`,
  };
}
