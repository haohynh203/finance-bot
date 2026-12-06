import { findAmounts, formatVnd, parseAmount, parseDebtText, toLocalDate } from "@finance/shared";
import { Bot, InlineKeyboard, InputFile, type Context } from "grammy";
import type { BotInfo as UserFromGetMe } from "./types";
import { Db } from "../database/db";
import { allowedGroupId, isTelegramUserAllowed, type Env } from "../env";
import { createSession } from "../services/auth";
import { collectBudgetAlerts, listBudgets, type BudgetStatus } from "../services/budgets";
import { listCategories } from "../services/categories";
import { isAiConfigured, type AiDeps, type AiMedia } from "../services/gemini";
import { afterSaveHint } from "../services/hints";
import { askAdvisor, looksLikeMoneyQuestion } from "../services/advisor";
import { deleteDebt, payDebt, undoDebtPayment } from "../services/debts";
import { debtListView, goalFromText, handleDebtText, paidView, subFromText } from "./extras";
import { exportBackup, transactionsCsv } from "../services/exports";
import {
  cancelPending,
  confirmPending,
  intake,
  listOpenPending,
  saveProposalsNow,
  setPendingCategory,
  setPendingWallet,
  type Proposal,
} from "../services/intake";
import {
  deleteTransaction,
  deleteTransactions,
  getTransaction,
  restoreTransaction,
  updateTransaction,
} from "../services/ledger";
import { allowSkipped, createIngestToken, proposalMessage, revokeIngestToken } from "../services/ingest";
import { notifyOnce } from "../services/notifications";
import { getSettings, updateSettings, type SettingsDto } from "../services/settings";
import { paySubscription, skipSubscription } from "../services/subscriptions";
import { ensureUser, type UserRecord } from "../services/users";
import { listWallets } from "../services/wallets";
import { budgetAlertMessage } from "../cron/messages";
import { AppError } from "../utils/errors";
import { createLogger, errorFields } from "../utils/logger";
import { bold, esc, formatNotice, HTML, italic } from "../utils/telegramHtml";
import {
  confirmKeyboard,
  mainKeyboard,
  MENU,
  navRow,
  needsCategory,
  OLD_MENU,
  pickList,
  savedKeyboard,
  type QuickCategories,
} from "./keyboards";
import { clearState, getState, setState, type BotState } from "./session";
import {
  balanceView,
  budgetView,
  historyView,
  skippedView,
  todayView,
  overviewView,
  periodView,
  ledgerText,
  proposalText,
  savedText,
  savingView,
  subscriptionView,
  txLine,
  type View,
} from "./views";

type Ctx = Context & { appUser: UserRecord };

const MAX_CLEAR = 500; // messages per /clear (5 API calls)
const MAX_PHOTO_BYTES = 4_000_000;
const MAX_VOICE_BYTES = 1_500_000;
const MAX_VOICE_SECONDS = 90;

const HELP = `<b>Nhắn như nói chuyện</b>
• <code>cà phê 25k</code>
• <code>tối qua nhậu hết 200k</code>
• <code>mẹ cho 500k</code>
• <code>ăn phở 45k và trà đá 5k</code>
• <code>chuyển 500k từ ngân hàng sang tiền mặt</code>
• Gửi <b>ảnh hóa đơn</b> hoặc <b>tin nhắn thoại</b> (cần bật AI, ảnh sẽ được gửi cho Gemini để đọc)
Khoản rõ ràng được lưu ngay, chạm Sửa nếu chưa đúng. Khoản AI đọc hoặc chuyển ví thì mình hỏi lại trước.

<b>Nợ</b>
• <code>cho Nam mượn 500k</code> · <code>mượn Hùng 2tr hạn 15/12</code>
• <code>Nam trả 200k</code> · <code>trả Hùng 1tr</code>
/debt xem sổ nợ

<b>Hỏi AI</b> (cần bật AI, gửi số tổng và vài khoản chi lớn cho Gemini)
• <code>tháng này tiêu gì nhiều nhất?</code> · /ask gợi ý tiết kiệm

<b>Mục tiêu và định kỳ</b>
/goal mua laptop 15tr hạn 31/3 · /goal nạp 500k laptop
/sub Netflix 260k ngày 5 · /sub tiền trọ 3tr ngày 1 tự ghi

<b>Ghi chép</b>
/expense /income /transfer /add
/undo hoàn tác · /history lịch sử · /search tìm kiếm
/skipped thông báo app đã bị bỏ qua
/clear dọn chat (mặc định 200 tin gần nhất, tối đa 500; Telegram chỉ cho xóa tin dưới 48 giờ)

<b>Xem tiền</b>
/balance /wallet
/today /week /month /year /report
/budget /saving /subscription

<b>Khác</b>
/export tải CSV và bản sao lưu
/login đăng nhập Web
/pending các khoản đang chờ xác nhận
/shortcut tự ghi từ thông báo ngân hàng (iPhone)
/menu /settings /help`;

/** The first message: just enough to start; everything else is in /help. */
const START = `Cứ nhắn như nói chuyện, mình tự ghi:
• <code>cà phê 25k</code>
• <code>hôm qua đổ xăng 50k</code>
• <code>mẹ cho 500k</code>
• <code>cho Nam mượn 500k</code>

Ghi sai thì chạm <b>Sửa</b> ngay dưới tin. Biểu đồ và quản lý chi tiết ở nút <b>Dashboard</b> cạnh ô nhập tin.
Gõ /help để xem mọi lệnh.`;

const SETTING_TOGGLES = [
  ["dailyReport", "Báo cáo ngày"],
  ["weeklyReport", "Báo cáo tuần"],
  ["monthlyReport", "Báo cáo tháng"],
  ["budgetAlerts", "Cảnh báo ngân sách"],
  ["subscriptionReminders", "Nhắc thanh toán"],
  ["eveningReminder", "Nhắc tối nếu chưa ghi"],
  ["aiEnabled", "AI (Gemini)"],
] as const;

function settingsKeyboard(s: SettingsDto) {
  const kb = new InlineKeyboard();
  for (const [k, label] of SETTING_TOGGLES) kb.text(`${s[k] ? "✅" : "⬜️"} ${label}`, `set:${k}`).row();
  return kb;
}

export interface BotDeps {
  botInfo: UserFromGetMe;
  fetchFn?: typeof fetch;
}

export function createBot(env: Env, deps: BotDeps, requestId: string) {
  const db = new Db(env.DB);
  const log = createLogger(env.LOG_LEVEL, { requestId });
  const bot = new Bot<Ctx>(env.TELEGRAM_BOT_TOKEN!, {
    botInfo: deps.botInfo,
    client: deps.fetchFn ? { fetch: deps.fetchFn as never } : undefined,
  });
  const appUrl = env.APP_URL?.replace(/\/$/, "");

  const groupId = allowedGroupId(env);
  /** "/cmd@OtherBot" is meant for another bot in the same group. */
  const forAnotherBot = (text: string) => {
    const mention = text.match(/^\/[a-z0-9_]+@(\w+)/i)?.[1];
    return !!mention && mention.toLowerCase() !== deps.botInfo.username?.toLowerCase();
  };

  // Guard: private chats or the one allowed group; allowlisted humans only (messages AND callback queries).
  bot.use(async (ctx, next) => {
    if (!ctx.from || !ctx.chat || ctx.from.is_bot) return;
    const text = ctx.message?.text ?? "";
    if (forAnotherBot(text)) return;
    const isPrivate = ctx.chat.type === "private";
    if (!isPrivate && ctx.chat.id !== groupId) {
      if (!text.startsWith("/")) return;
      // Only the owner learns the group id (needed for TELEGRAM_ALLOWED_GROUP_ID).
      const hint = isTelegramUserAllowed(env, ctx.from.id) ? `\nID nhóm này: ${ctx.chat.id}` : "";
      await ctx.reply(`Vì lý do bảo mật, bot chỉ hoạt động trong chat riêng hoặc nhóm đã được cấp quyền.${hint}`);
      return;
    }
    if (!isTelegramUserAllowed(env, ctx.from.id)) {
      log.warn("blocked telegram user");
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: "Không được phép." });
      else if (isPrivate)
        await ctx.reply(`Bạn chưa được cấp quyền sử dụng bot này.\nTelegram ID của bạn: ${ctx.from.id}`);
      return;
    }
    ctx.appUser = await ensureUser(db, ctx.from, env.APP_TIMEZONE ?? "Asia/Ho_Chi_Minh");
    if (ctx.appUser.status !== "active") return;
    await next();
  });

  const send = (ctx: Ctx, v: View) => ctx.reply(v.text, { ...HTML, reply_markup: v.keyboard });
  const today = (ctx: Ctx) => toLocalDate(Date.now(), ctx.appUser.timezone);
  const chatId = (ctx: Ctx) => ctx.chat!.id;
  const inGroup = (ctx: Ctx) => ctx.chat!.type !== "private";
  const actx = (ctx: Ctx) => ({ userId: ctx.appUser.id, source: "bot", requestId });

  async function budgetCheck(ctx: Ctx, loaded?: BudgetStatus[]) {
    try {
      for (const a of await collectBudgetAlerts(db, ctx.appUser.id, ctx.appUser.timezone, Date.now(), loaded)) {
        await notifyOnce(
          db,
          env,
          log,
          { userId: ctx.appUser.id, telegramId: ctx.from!.id, kind: "budget", ...budgetAlertMessage(a) },
          async (_e, _id, text) => {
            await ctx.reply(formatNotice(text), HTML);
          },
        );
      }
    } catch (e) {
      log.warn("budget alert failed", errorFields(e));
    }
  }

  // ---- Multi-step flows -------------------------------------------------------------
  async function prompt(ctx: Ctx, s: BotState) {
    const user = ctx.appUser;
    if (s.flow === "search")
      return ctx.reply("Nhập từ khóa cần tìm:", { reply_markup: navRow(new InlineKeyboard(), false) });
    if (s.flow === "tx") {
      const example = s.type === "income" ? "“lương 15tr” hoặc “500k”" : "“45k ăn phở” hoặc “45k”";
      return ctx.reply(
        `${s.type === "income" ? "Thu" : "Chi"} bao nhiêu? Nhập số tiền, kèm nội dung nếu muốn, ví dụ ${example}.`,
        { reply_markup: navRow(new InlineKeyboard(), false) },
      );
    }
    const wallets = await listWallets(db, user.id);
    const walletButtons = (skip?: string) =>
      pickList(
        wallets
          .filter((w) => w.id !== skip)
          .slice(0, 30)
          .map((w) => ({ id: w.id, label: `${w.name} (${formatVnd(w.balance)})` })),
        "w",
        1,
      );
    if (s.step === "from") {
      if (wallets.length < 2) {
        await clearState(db, chatId(ctx));
        return ctx.reply("Bạn cần ít nhất 2 ví để chuyển tiền. Tạo thêm trong Dashboard → Ví.");
      }
      return ctx.reply("Chuyển từ ví nào?", { reply_markup: navRow(walletButtons(), false) });
    }
    if (s.step === "to") return ctx.reply("Chuyển đến ví nào?", { reply_markup: navRow(walletButtons(s.walletId)) });
    const from = wallets.find((w) => w.id === s.walletId);
    const to = wallets.find((w) => w.id === s.toWalletId);
    return ctx.reply(`Chuyển bao nhiêu từ ${esc(from?.name ?? "")} sang ${esc(to?.name ?? "")}? Ví dụ “500k”.`, {
      ...HTML,
      reply_markup: navRow(new InlineKeyboard()),
    });
  }

  async function go(ctx: Ctx, s: BotState) {
    await setState(db, chatId(ctx), ctx.appUser.id, s);
    await prompt(ctx, s);
  }

  /** The owner picked both wallets and typed the amount: that is explicit enough to save without asking again. */
  async function saveTransfer(ctx: Ctx, s: Extract<BotState, { flow: "transfer" }>, amount: number) {
    const wallets = await listWallets(db, ctx.appUser.id);
    const from = wallets.find((w) => w.id === s.walletId);
    const to = wallets.find((w) => w.id === s.toWalletId);
    if (!from || !to || from.id === to.id) throw new AppError("VALIDATION_ERROR", "Ví không hợp lệ, hãy bắt đầu lại.");
    const now = Date.now();
    const p: Proposal = {
      type: "transfer",
      amount,
      walletId: from.id,
      walletName: from.name,
      toWalletId: to.id,
      toWalletName: to.name,
      categoryId: null,
      categoryName: null,
      title: "Chuyển tiền",
      occurredAt: now,
      date: toLocalDate(now, ctx.appUser.timezone),
    };
    // a failure (e.g. not enough money) keeps the flow open, so the owner can type another amount
    const { saved } = await saveProposalsNow(db, ctx.appUser.id, [p], "bot", { requestId });
    await clearState(db, chatId(ctx));
    const tx = saved[0]!;
    const after = (await listWallets(db, ctx.appUser.id))
      .filter((w) => w.id === from.id || w.id === to.id)
      .map((w) => `${esc(w.name)}: ${bold(formatVnd(w.balance))}`);
    await ctx.reply(`${bold("Đã chuyển")}\n\n${txLine(tx)}\n\n${italic("Số dư hiện tại")}\n${after.join("\n")}`, {
      ...HTML,
      reply_markup: new InlineKeyboard().text("Hoàn tác", `del:${tx.id}`),
    });
  }

  async function onFlowText(ctx: Ctx, s: BotState, text: string): Promise<void> {
    if (s.flow === "search") {
      await clearState(db, chatId(ctx));
      await send(ctx, await historyView(db, ctx.appUser, text.slice(0, 100)));
      return;
    }
    if (s.flow === "tx") {
      if (!findAmounts(text).length) {
        await ctx.reply("Mình chưa thấy số tiền. Nhập lại, ví dụ “45k ăn phở” hoặc “1tr5”.");
        return;
      }
      await clearState(db, chatId(ctx));
      await quickAdd(ctx, text.slice(0, 500), false, s.type);
      return;
    }
    if (s.step !== "amount") {
      await ctx.reply("Hãy chọn ví bằng các nút bên trên, hoặc /cancel để hủy.");
      return;
    }
    const amount = parseAmount(text);
    if (!amount) {
      await ctx.reply("Mình chưa xác định được số tiền. Nhập lại, ví dụ “500k” hoặc “1tr5”.");
      return;
    }
    await saveTransfer(ctx, s, amount);
  }

  async function quickAdd(
    ctx: Ctx,
    text: string,
    unprompted = false,
    forceKind?: "income" | "expense",
    aiDeps: AiDeps = {},
  ) {
    // The group also hosts other bots: ignore free text without an amount (and never send it to AI).
    if (unprompted && inGroup(ctx) && findAmounts(text).length === 0) return;
    if (!forceKind && !aiDeps.media) {
      // "cho Nam mượn 500k", "Nam trả 200k": a debt, not spending
      const debt = parseDebtText(text, today(ctx));
      if (debt) {
        const v = await handleDebtText(db, actx(ctx), ctx.appUser.timezone, debt);
        if (v) return void (await send(ctx, v));
      }
      if (!findAmounts(text).length && looksLikeMoneyQuestion(text)) return ask(ctx, text);
    }
    const r = await intake(db, env, log, ctx.appUser, text, "bot", { ...aiDeps, autoSave: true, requestId }, forceKind);
    if (r.problems.length) await ctx.reply(r.problems.join("\n"));
    // Clear typed entries were saved at once by intake; the owner taps only to fix. Anything the AI had to
    // guess, anything the rules had a question about, and moves between wallets wait for a tap.
    if (r.saved && r.pendingId) {
      const saved = r.saved;
      const tz = ctx.appUser.timezone;
      const first = saved[0]!;
      // balances and budgets are read after the save, in parallel
      const [wallets, budgets] = await Promise.all([
        listWallets(db, ctx.appUser.id),
        listBudgets(db, ctx.appUser.id, tz),
      ]);
      if (saved.length === 1 && (first.type === "income" || first.type === "expense")) {
        const w = wallets.find((x) => x.id === first.walletId);
        const balance = w ? `${italic("Số dư hiện tại")}\n${esc(w.name)}: ${bold(formatVnd(w.balance))}` : "";
        const hint = await afterSaveHint(db, ctx.appUser.id, tz, first, budgets).catch(() => "");
        const quick: QuickCategories = {
          type: first.type,
          selectedId: first.categoryId,
          categories: r.categories,
          walletId: first.walletId,
          wallets,
        };
        const ask = needsCategory(quick);
        const foot = ask ? italic("Mình chưa rõ danh mục, chạm để chọn:") : undefined;
        await ctx.reply(savedText(first, tz, undefined, [balance, hint].filter(Boolean).join("\n\n"), foot), {
          ...HTML,
          reply_markup: savedKeyboard(first.id, quick, ask),
        });
      } else {
        const balances = wallets
          .filter((w) => saved.some((t) => t.walletId === w.id))
          .map((w) => `${esc(w.name)}: ${bold(formatVnd(w.balance))}`);
        await ctx.reply(
          `${bold(`Đã lưu ${saved.length} giao dịch`)}\n\n${ledgerText(saved, tz)}\n\n${italic("Số dư hiện tại")}\n${balances.join("\n")}`,
          { ...HTML, reply_markup: new InlineKeyboard().text("Hoàn tác", `delp:${r.pendingId}`) },
        );
      }
      await budgetCheck(ctx, budgets);
      return;
    }
    if (r.pendingId) {
      const one = r.proposals.length === 1 && r.proposals[0]!.type !== "transfer" ? r.proposals[0]! : null;
      if (one) {
        // one income/expense: offer one-tap categories, since the rules often cannot tell
        await ctx.reply(proposalMessage(one, today(ctx)), {
          ...HTML,
          reply_markup: confirmKeyboard(r.pendingId, {
            type: one.type as "income" | "expense",
            selectedId: one.categoryId,
            categories: r.categories,
            walletId: one.walletId,
            wallets: r.wallets,
          }),
        });
      } else {
        const text = (r.usedAi ? "(AI đề xuất)\n" : "") + proposalText(r.proposals, today(ctx));
        await ctx.reply(text, { ...HTML, reply_markup: confirmKeyboard(r.pendingId) });
      }
    } else if (!r.problems.length)
      await ctx.reply(
        aiDeps.media
          ? "Mình không thấy khoản thu chi rõ ràng trong ảnh hoặc tin thoại này. Bạn nhập tay giúp mình, ví dụ “cà phê 25k”."
          : "Mình chưa nhận diện được giao dịch. Ví dụ: “cà phê 25k” — hoặc gõ /help.",
      );
  }

  async function aiOn(ctx: Ctx): Promise<boolean> {
    if (!isAiConfigured(env)) return false;
    const pref = await db.first<{ ai_enabled: number }>(
      `SELECT ai_enabled FROM user_settings WHERE user_id = ?`,
      ctx.appUser.id,
    );
    return !!pref?.ai_enabled;
  }

  /** "Tháng này tiêu gì nhiều nhất?" answered by the AI from a summary of the owner's numbers. */
  async function ask(ctx: Ctx, question: string) {
    if (!question.trim())
      return ctx.reply("Hỏi mình về chi tiêu, ví dụ: /ask tháng này tiêu gì nhiều nhất? hoặc /ask gợi ý tiết kiệm");
    if (!(await aiOn(ctx))) return ctx.reply("Hỏi AI cần bật AI. Vào /settings, bật “AI (Gemini)”.");
    await ctx.replyWithChatAction("typing").catch(() => undefined);
    const r = await askAdvisor(db, env, log, ctx.appUser, question.slice(0, 300), { fetchFn: deps.fetchFn });
    if (!r.ok)
      return ctx.reply(
        r.reason === "limit"
          ? "Đã hết lượt AI hôm nay. Xem số liệu bằng /month hoặc /report."
          : "AI tạm thời không trả lời được, thử lại sau nhé.",
      );
    return ctx.reply(
      `${esc(r.text)}

${italic("AI trả lời từ số liệu của bạn và có thể sai. Đối chiếu bằng /month.")}`,
      HTML,
    );
  }

  async function undo(ctx: Ctx) {
    // Only the most recently CREATED live transaction, and always with confirmation
    const row = await db.first<{ id: string }>(
      `SELECT id FROM transactions WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      ctx.appUser.id,
    );
    if (!row) return ctx.reply("Không có giao dịch nào để hoàn tác.");
    const tx = await getTransaction(db, ctx.appUser.id, row.id);
    return ctx.reply(`${bold("Hoàn tác giao dịch này?")}\n\n${txLine(tx)}`, {
      ...HTML,
      reply_markup: new InlineKeyboard().text("Hoàn tác", `del:${tx.id}`).text("Không", "nav:cancel"),
    });
  }

  async function doExport(ctx: Ctx) {
    const { csv, truncated } = await transactionsCsv(db, ctx.appUser.id, ctx.appUser.timezone, {
      sort: "occurred_at",
      order: "desc",
    });
    const day = toLocalDate(Date.now(), ctx.appUser.timezone);
    await ctx.replyWithDocument(
      new InputFile(new TextEncoder().encode(csv), `finance-${day}.csv`),
      truncated ? { caption: "Đã giới hạn 5000 dòng mới nhất." } : undefined,
    );
    await ctx.replyWithDocument(
      new InputFile(
        new TextEncoder().encode(JSON.stringify(await exportBackup(db, ctx.appUser.id))),
        `finance-backup-${day}.json`,
      ),
    );
  }

  async function openDashboard(ctx: Ctx) {
    if (!appUrl?.startsWith("https://"))
      return ctx.reply(
        "Dashboard chưa được cấu hình (APP_URL cần là https). Dùng /login để lấy liên kết đăng nhập khi phát triển.",
      );
    // Telegram only accepts web_app buttons in private chats.
    if (inGroup(ctx))
      return ctx.reply("Mini App chỉ mở được trong chat riêng với bot:", {
        reply_markup: new InlineKeyboard().url(
          "Mở chat riêng",
          `https://t.me/${deps.botInfo.username}?start=dashboard`,
        ),
      });
    return ctx.reply("Xem biểu đồ và quản lý mọi thứ trong Mini App:", {
      reply_markup: new InlineKeyboard().webApp("Mở Mini App", appUrl),
    });
  }

  async function login(ctx: Ctx) {
    if (!env.SESSION_SECRET || !appUrl) return ctx.reply("Đăng nhập web chưa được cấu hình.");
    const { token } = await createSession(db, env.SESSION_SECRET, ctx.appUser.id, "web", "login_link");
    // Token travels in the URL fragment so it never reaches server or proxy logs.
    // A login link is a credential: it is only ever delivered to the private chat.
    const message = `Liên kết đăng nhập Web (dùng một lần, hết hạn sau 10 phút). Không chia sẻ cho ai:\n${appUrl}/login#${token}`;
    const options = { link_preview_options: { is_disabled: true }, protect_content: true };
    if (!inGroup(ctx)) return ctx.reply(message, options);
    try {
      await ctx.api.sendMessage(ctx.from!.id, message, options);
    } catch (e) {
      log.warn("could not send login link privately", errorFields(e));
      return ctx.reply("Hãy mở chat riêng với bot, bấm Start, rồi gửi /login lại.");
    }
    return ctx.reply("Đã gửi liên kết đăng nhập vào chat riêng của bạn.");
  }

  /** Gives the phone its own revocable token. It is a credential: private chat only, shown once. */
  async function shortcut(ctx: Ctx, arg: string) {
    if (inGroup(ctx)) return ctx.reply("Lệnh này chỉ dùng trong chat riêng với bot.");
    if (arg.toLowerCase() === "off") {
      const removed = await revokeIngestToken(db, ctx.appUser.id);
      return ctx.reply(removed ? "Đã tắt. Phím tắt cũ không còn gửi được nữa." : "Bạn chưa bật phím tắt nào.");
    }
    if (!env.SESSION_SECRET || !appUrl?.startsWith("https://")) return ctx.reply("Tính năng này chưa được cấu hình.");
    const token = await createIngestToken(db, env.SESSION_SECRET, ctx.appUser.id);
    const text = [
      bold("Phím tắt đọc thông báo ngân hàng"),
      "Địa chỉ gửi:",
      `<code>${esc(appUrl)}/api/v1/ingest/notification</code>`,
      "Mã bí mật (chạm để sao chép, dán vào header Authorization sau chữ Bearer):",
      `<code>${esc(token)}</code>`,
      italic(
        "Mã chỉ hiện một lần và chỉ dùng được để gửi thông báo, không đọc được dữ liệu. Dán xong hãy xóa tin này. Gõ /shortcut để tạo mã mới (mã cũ hết hiệu lực) hoặc /shortcut off để tắt.",
      ),
      "Cách tạo phím tắt: xem mục “Tự ghi từ thông báo ngân hàng” trong README.",
    ].join("\n\n");
    return ctx.reply(text, { ...HTML, protect_content: true, link_preview_options: { is_disabled: true } });
  }

  const showSettings = async (ctx: Ctx) => {
    const s = await getSettings(db, ctx.appUser.id);
    const text = `${bold("Cài đặt")}\nMúi giờ: ${esc(s.timezone)}\nBáo cáo lúc ${s.reportHour}:00, nhắc hẹn lúc ${s.reminderHour}:00\n\nBấm để bật hoặc tắt:`;
    await ctx.reply(text, { ...HTML, reply_markup: settingsKeyboard(s) });
  };

  const startTx = (type: "income" | "expense") => (ctx: Ctx) => go(ctx, { flow: "tx", type, step: "amount" });
  const view = (fn: (d: Db, u: UserRecord) => Promise<View>) => async (ctx: Ctx) => {
    await send(ctx, await fn(db, ctx.appUser));
  };

  /** Telegram has no "clear history" for bots: delete the latest message ids, newest batch first. */
  async function clearChat(ctx: Ctx, arg: string) {
    if (ctx.chat?.type !== "private") return ctx.reply("Lệnh /clear chỉ dùng trong chat riêng với bot.");
    const chat = ctx.chat.id;
    const count = Math.min(Math.max(Number(arg) || 200, 1), MAX_CLEAR);
    const last = ctx.msg!.message_id;
    // Telegram rejects a whole batch when one message is too old (48h), so split it to find where the
    // deletable messages end. Ids grow with time: once a message is undeletable, every older one is too.
    // Returns false once that boundary has been reached.
    const del = async (ids: number[]): Promise<boolean> => {
      try {
        await ctx.api.deleteMessages(chat, ids);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/can't be deleted|not found/i.test(msg)) throw err;
        if (ids.length === 1) return false;
        const mid = Math.ceil(ids.length / 2);
        return (await del(ids.slice(mid))) && (await del(ids.slice(0, mid)));
      }
    };
    let failed = "";
    try {
      for (let to = last; to > Math.max(last - count, 0); to -= 100) {
        const from = Math.max(to - 99, last - count + 1, 1);
        const ids = Array.from({ length: to - from + 1 }, (_, i) => from + i);
        if (!(await del(ids))) break;
      }
    } catch (err) {
      failed = err instanceof Error ? err.message : String(err);
      console.warn("clear chat failed", failed);
    }
    return ctx.reply(failed ? `⚠️ Dọn chat chưa xong: ${esc(failed)}` : "Đã dọn chat.", {
      ...HTML,
      reply_markup: mainKeyboard(),
    });
  }

  const actions: Record<string, (ctx: Ctx, arg: string) => Promise<unknown>> = {
    start: (ctx, arg) => {
      if (arg === "dashboard") return openDashboard(ctx);
      return ctx.reply(`Chào ${esc(ctx.from!.first_name)}! Mình là sổ thu chi của bạn.\n\n${START}`, {
        ...HTML,
        reply_markup: mainKeyboard(),
      });
    },
    help: (ctx) => ctx.reply(HELP, HTML),
    menu: (ctx) => ctx.reply("Chọn chức năng bên dưới.", { reply_markup: mainKeyboard() }),
    cancel: (ctx) => ctx.reply("Đã hủy."),
    clear: clearChat,
    add: async (ctx, arg) =>
      arg
        ? quickAdd(ctx, arg)
        : ctx.reply("Bạn muốn thêm gì?", {
            reply_markup: new InlineKeyboard()
              .text("Thu", "flow:income")
              .text("Chi", "flow:expense")
              .text("Chuyển", "flow:transfer"),
          }),
    income: async (ctx, arg) => (arg ? quickAdd(ctx, arg, false, "income") : startTx("income")(ctx)),
    expense: async (ctx, arg) => (arg ? quickAdd(ctx, arg, false, "expense") : startTx("expense")(ctx)),
    transfer: (ctx) => go(ctx, { flow: "transfer", step: "from" }),
    balance: view(balanceView),
    wallet: view(balanceView),
    today: view(todayView),
    week: view((d, u) => periodView(d, u, "week", "Tuần này")),
    month: view((d, u) => periodView(d, u, "month", "Tháng này")),
    year: view((d, u) => periodView(d, u, "year", "Năm nay")),
    report: (ctx) =>
      ctx.reply("Chọn kỳ báo cáo:", {
        reply_markup: new InlineKeyboard()
          .text("Hôm nay", "rp:today")
          .text("Tuần", "rp:week")
          .row()
          .text("Tháng", "rp:month")
          .text("Tháng trước", "rp:last_month")
          .row()
          .text("Năm", "rp:year"),
      }),
    budget: view(budgetView),
    saving: view(savingView),
    subscription: view(subscriptionView),
    debt: view(debtListView),
    ask: (ctx, arg) => ask(ctx, arg),
    goal: async (ctx, arg) => {
      if (!arg) return send(ctx, await savingView(db, ctx.appUser));
      const v = await goalFromText(db, actx(ctx), ctx.appUser.timezone, arg);
      return v ? send(ctx, v) : ctx.reply("Ví dụ: /goal mua laptop 15tr hạn 31/3, hoặc /goal nạp 500k laptop");
    },
    sub: async (ctx, arg) => {
      if (!arg) return send(ctx, await subscriptionView(db, ctx.appUser));
      const v = await subFromText(db, actx(ctx), ctx.appUser.timezone, arg);
      return v ? send(ctx, v) : ctx.reply("Ví dụ: /sub Netflix 260k ngày 5, /sub tiền trọ 3tr ngày 1 tự ghi");
    },
    history: view(historyView),
    skipped: view(skippedView),
    search: async (ctx, arg) =>
      arg
        ? send(ctx, await historyView(db, ctx.appUser, arg.slice(0, 100)))
        : go(ctx, { flow: "search", step: "query" }),
    export: doExport,
    undo,
    settings: showSettings,
    login,
    shortcut,
    pending: async (ctx) => {
      const open = await listOpenPending(db, ctx.appUser.id, 5);
      if (!open.length) return ctx.reply("Không có khoản nào đang chờ xác nhận.");
      const [categories, wallets] = await Promise.all([
        listCategories(db, ctx.appUser.id, false),
        listWallets(db, ctx.appUser.id),
      ]);
      for (const o of open.reverse()) {
        const one = o.proposals.length === 1 && o.proposals[0]!.type !== "transfer" ? o.proposals[0]! : null;
        await ctx.reply(one ? proposalMessage(one, today(ctx)) : proposalText(o.proposals, today(ctx)), {
          ...HTML,
          reply_markup: confirmKeyboard(
            o.id,
            one
              ? {
                  type: one.type as "income" | "expense",
                  selectedId: one.categoryId,
                  categories,
                  walletId: one.walletId,
                  wallets,
                }
              : undefined,
          ),
        });
      }
    },
    dashboard: openDashboard,
  };

  const menuMap: Record<string, string> = {
    [MENU.overview]: "overview",
    [MENU.income]: "income",
    [MENU.expense]: "expense",
    [MENU.transfer]: "transfer",
    [MENU.wallets]: "wallet",
    [MENU.history]: "history",
    [MENU.budget]: "budget",
    [MENU.saving]: "saving",
    [MENU.subs]: "subscription",
    [MENU.debt]: "debt",
    [MENU.stats]: "report",
    [MENU.settings]: "settings",
    [OLD_MENU.dashboard]: "dashboard",
  };
  actions.overview = view(overviewView);

  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    const cmd = text.match(/^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
    const name = cmd ? cmd[1]!.toLowerCase() : (menuMap[text] ?? menuMap[text.replace(/^[^\p{L}]+/u, "")]);
    // Unknown commands in the group usually belong to another bot.
    if (cmd && !actions[name!] && inGroup(ctx) && !text.includes("@")) return;
    if (name) {
      await clearState(db, chatId(ctx)); // a command or menu button always leaves the current flow
      const action = actions[name];
      if (action) await action(ctx, cmd?.[2]?.trim() ?? "");
      else await ctx.reply("Lệnh không tồn tại. Gõ /help.");
      return;
    }
    const state = await getState(db, chatId(ctx), ctx.appUser.id);
    if (state) await onFlowText(ctx, state, text);
    else await quickAdd(ctx, text.slice(0, 500), true);
  });

  // A photo (receipt) or a voice message: the AI reads it, then the owner confirms like any AI proposal.
  bot.on(["message:photo", "message:voice"], async (ctx) => {
    if (ctx.chat.type !== "private") return;
    const msg = ctx.message;
    const photo = msg.photo?.at(-1);
    const voice = msg.voice;
    const file = photo ?? voice;
    if (!file) return;
    const limit = photo ? MAX_PHOTO_BYTES : MAX_VOICE_BYTES;
    if ((file.file_size ?? 0) > limit || (voice && voice.duration > MAX_VOICE_SECONDS))
      return void (await ctx.reply(
        photo
          ? "Ảnh lớn quá. Chụp lại gần hơn hoặc nhập tay giúp mình."
          : "Tin thoại dài quá. Nói ngắn dưới 1 phút giúp mình.",
      ));
    if (!(await aiOn(ctx)))
      return void (await ctx.reply("Đọc ảnh và tin thoại cần bật AI. Vào /settings, bật “AI (Gemini)”."));
    await ctx.replyWithChatAction("typing").catch(() => undefined);
    let media: AiMedia;
    try {
      const info = await ctx.api.getFile(file.file_id);
      if (!info.file_path) throw new Error("no file path");
      const res = await (deps.fetchFn ?? fetch)(
        `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${info.file_path}`,
      );
      if (!res.ok) throw new Error(`download ${res.status}`);
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength > limit) throw new Error("too large");
      media = { mimeType: photo ? "image/jpeg" : (voice?.mime_type ?? "audio/ogg"), data: toBase64(bytes) };
    } catch (e) {
      log.warn("could not fetch the file", errorFields(e));
      return void (await ctx.reply("Mình không tải được tệp này. Thử gửi lại hoặc nhập tay giúp mình."));
    }
    await quickAdd(ctx, (msg.caption ?? "").slice(0, 300), false, undefined, { media, fetchFn: deps.fetchFn });
  });

  bot.on("callback_query:data", async (ctx) => {
    const [op, a = "", b = ""] = ctx.callbackQuery.data.split(":");
    const done = (text?: string) => ctx.answerCallbackQuery(text ? { text } : undefined);
    const replace = (html: string, kb?: InlineKeyboard) => ctx.editMessageText(html, { ...HTML, reply_markup: kb });
    const userId = ctx.appUser.id;
    // Every operation below is scoped by ctx.appUser.id, so forged callback data cannot reach other users.
    switch (op) {
      case "qcat": // a category tapped while none was chosen: pick it and save in one go
      case "ok": {
        if (op === "qcat") await setPendingCategory(db, userId, a, b);
        const saved = await confirmPending(db, userId, a, requestId);
        await done("Đã lưu");
        // Show where the money stands afterwards, so no second command is needed.
        const touched = new Set(saved.flatMap((t) => [t.walletId, t.toWalletId]));
        const balances = (await listWallets(db, userId))
          .filter((w) => touched.has(w.id))
          .map((w) => `${esc(w.name)}: ${bold(formatVnd(w.balance))}`);
        const one = saved.length === 1 ? saved[0]! : null;
        if (one && (one.type === "income" || one.type === "expense")) {
          // the same message and "Sửa" button as an entry saved straight away
          const categories = await listCategories(db, userId, false);
          const wallets = await listWallets(db, userId);
          await replace(
            savedText(one, ctx.appUser.timezone, undefined, `${italic("Số dư hiện tại")}\n${balances.join("\n")}`),
            savedKeyboard(one.id, {
              type: one.type,
              selectedId: one.categoryId,
              categories,
              walletId: one.walletId,
              wallets,
            }),
          );
        } else {
          const text = `${bold(`Đã lưu ${saved.length} giao dịch`)}\n\n${ledgerText(saved, ctx.appUser.timezone)}\n\n${italic("Số dư hiện tại")}\n${balances.join("\n")}`;
          await replace(text, new InlineKeyboard().text("Hoàn tác", one ? `del:${one.id}` : `delp:${a}`));
        }
        await budgetCheck(ctx);
        return;
      }
      case "cat":
      case "wal": {
        const p = op === "cat" ? await setPendingCategory(db, userId, a, b) : await setPendingWallet(db, userId, a, b);
        await done(op === "cat" ? `Danh mục: ${p.categoryName}` : `Ví: ${p.walletName}`);
        const [categories, wallets] = await Promise.all([listCategories(db, userId, false), listWallets(db, userId)]);
        await replace(
          proposalMessage(p, toLocalDate(Date.now(), ctx.appUser.timezone)),
          confirmKeyboard(a, {
            type: p.type as "income" | "expense",
            selectedId: p.categoryId,
            categories,
            walletId: p.walletId,
            wallets,
          }),
        );
        return;
      }
      case "ecat":
      case "ewal": {
        const tx = await getTransaction(db, userId, a);
        if (tx.type !== "income" && tx.type !== "expense")
          throw new AppError("VALIDATION_ERROR", "Không sửa nhanh được loại này.");
        const [categories, wallets] = await Promise.all([listCategories(db, userId, false), listWallets(db, userId)]);
        let patch: { categoryId?: string; walletId?: string };
        if (op === "ecat") {
          const c = categories.find((x) => x.key === b && x.kind === tx.type);
          if (!c) throw new AppError("NOT_FOUND", "Danh mục không còn tồn tại.");
          patch = { categoryId: c.id };
        } else {
          const m = b.length >= 4 ? wallets.filter((w) => w.id.startsWith(b)) : [];
          if (m.length !== 1) throw new AppError("NOT_FOUND", "Ví không còn tồn tại.");
          patch = { walletId: m[0]!.id };
        }
        const next = await updateTransaction(db, userId, a, patch, { source: "bot", requestId });
        await done("Đã sửa");
        await replace(
          savedText(next, ctx.appUser.timezone),
          savedKeyboard(
            next.id,
            {
              type: next.type as "income" | "expense",
              selectedId: next.categoryId,
              categories,
              walletId: next.walletId,
              wallets,
            },
            true,
          ),
        );
        return;
      }
      case "edit":
      case "fin": {
        const tx = await getTransaction(db, userId, a);
        if (tx.deletedAt) throw new AppError("CONFLICT", "Giao dịch đã bị xóa.");
        if (tx.type !== "income" && tx.type !== "expense")
          throw new AppError("VALIDATION_ERROR", "Không sửa nhanh được loại này.");
        const [categories, wallets] = await Promise.all([listCategories(db, userId, false), listWallets(db, userId)]);
        await done();
        await ctx.editMessageReplyMarkup({
          reply_markup: savedKeyboard(
            tx.id,
            { type: tx.type, selectedId: tx.categoryId, categories, walletId: tx.walletId, wallets },
            op === "edit",
          ),
        });
        return;
      }
      case "dbl":
        await done();
        await send(ctx, await debtListView(db, ctx.appUser));
        return;
      case "dbd":
        await deleteDebt(db, actx(ctx), a);
        await done("Đã hoàn tác");
        await replace("Đã xóa khoản nợ này.");
        return;
      case "dbu":
        await undoDebtPayment(db, actx(ctx), a);
        await done("Đã hoàn tác");
        await replace("Đã hoàn tác lần trả này.");
        return;
      case "dbp": {
        const r = await payDebt(db, actx(ctx), ctx.appUser.timezone, a, {});
        await done("Đã ghi");
        const v = paidView(r.debt, r.amount, r.paymentId);
        await ctx.reply(v.text, { ...HTML, reply_markup: v.keyboard });
        return;
      }
      case "sk": {
        const n = await allowSkipped(db, userId, Number(a));
        await done("Đã nhớ");
        await ctx.reply(
          `${bold("Đã nhớ")}\nLần sau thông báo ${esc(n.app || "kiểu này")} giống thế này mình sẽ hỏi bạn thay vì bỏ qua.\nKhoản này thì nhập tay giúp mình, ví dụ “cà phê 25k”.`,
          HTML,
        );
        return;
      }
      case "nn":
        await done("Ok");
        await replace("Ghi nhận: hôm nay không có khoản nào.");
        return;
      case "no":
        await cancelPending(db, userId, a);
        await done();
        await replace("Đã hủy, không lưu gì.");
        return;
      case "del": {
        const tx = await deleteTransaction(db, userId, a, actx(ctx));
        await done("Đã hoàn tác");
        await replace(
          `${bold("Đã hoàn tác")}\n\n${txLine(tx)}`,
          new InlineKeyboard().text("Khôi phục lại", `res:${a}`),
        );
        return;
      }
      case "delp": {
        const rows = await db.all<{ id: string }>(
          `SELECT id FROM transactions WHERE user_id = ? AND idempotency_key LIKE ?`,
          userId,
          `pending:${a.replace(/[^a-f0-9]/gi, "")}:%`,
        );
        const removed = await deleteTransactions(
          db,
          userId,
          rows.map((r) => r.id),
          actx(ctx),
        );
        await done("Đã hoàn tác");
        await replace(`Đã hoàn tác ${removed} giao dịch.`);
        return;
      }
      case "res": {
        const tx = await restoreTransaction(db, userId, a, actx(ctx));
        await done("Đã khôi phục");
        await replace(`${bold("Đã khôi phục")}\n\n${txLine(tx)}`);
        return;
      }
      case "sp": {
        const r = await paySubscription(db, actx(ctx), ctx.appUser.timezone, a, {}, b);
        await done("Đã ghi nhận");
        await ctx.reply(
          `Đã ghi chi ${formatVnd(r.transaction.amount)} cho ${r.subscription.name}. Kỳ tiếp: ${r.subscription.nextDueDate}.`,
        );
        await budgetCheck(ctx);
        return;
      }
      case "ss": {
        const s = await skipSubscription(db, actx(ctx), ctx.appUser.timezone, a, b);
        await done("Đã bỏ qua");
        await ctx.reply(`Đã bỏ qua kỳ ${b} của ${s.name}. Kỳ tiếp: ${s.nextDueDate}.`);
        return;
      }
      case "flow": {
        await done();
        if (a === "transfer") await go(ctx, { flow: "transfer", step: "from" });
        else if (a === "income" || a === "expense") await startTx(a)(ctx);
        return;
      }
      case "rp": {
        const names = {
          today: "Hôm nay",
          week: "Tuần này",
          month: "Tháng này",
          last_month: "Tháng trước",
          year: "Năm nay",
        } as const;
        if (!(a in names)) return void (await done());
        await done();
        await send(ctx, await periodView(db, ctx.appUser, a as keyof typeof names, names[a as keyof typeof names]));
        return;
      }
      case "set": {
        const key = SETTING_TOGGLES.find(([k]) => k === a)?.[0];
        if (!key) return void (await done());
        const cur = await getSettings(db, userId);
        const next = await updateSettings(db, actx(ctx), { [key]: !cur[key] });
        await done("Đã cập nhật");
        await ctx.editMessageReplyMarkup({ reply_markup: settingsKeyboard(next) });
        return;
      }
      case "w":
      case "nav": {
        if (op === "nav" && a === "cancel") {
          await clearState(db, chatId(ctx));
          await done();
          await replace("Đã hủy.");
          return;
        }
        const s = await getState(db, chatId(ctx), userId);
        if (!s || s.flow !== "transfer") {
          await done("Phiên đã hết hạn, hãy bắt đầu lại.");
          return;
        }
        await done();
        if (op === "nav") return go(ctx, { ...s, step: s.step === "amount" ? "to" : "from" });
        const wallets = await listWallets(db, userId);
        if (!wallets.some((w) => w.id === a)) return;
        if (s.step === "from") {
          // with two wallets the other one is the only place the money can go
          const others = wallets.filter((w) => w.id !== a);
          if (others.length === 1) return go(ctx, { ...s, walletId: a, toWalletId: others[0]!.id, step: "amount" });
          return go(ctx, { ...s, walletId: a, step: "to" });
        }
        if (s.step === "to" && a !== s.walletId) return go(ctx, { ...s, toWalletId: a, step: "amount" });
        return;
      }
      case "pnd":
        await done();
        await actions.pending!(ctx, "");
        return;
      default:
        await done();
    }
  });

  return bot;
}

/** Friendly Vietnamese error back to the chat; internal details stay in logs. */
export async function replyError(ctx: Context, err: unknown): Promise<void> {
  const msg = err instanceof AppError ? err.message : "Đã xảy ra lỗi, vui lòng thử lại sau.";
  if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: msg.slice(0, 190), show_alert: true });
  else if (ctx.chat) await ctx.reply(`⚠️ ${msg}`);
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
