import {
  addDays,
  addMonths,
  formatVnd,
  localParts,
  periodRange,
  rangeFromDates,
  toLocalDate,
  type DateRange,
} from "@finance/shared";
import { Db } from "../database/db";
import { isTelegramUserAllowed, type Env } from "../env";
import { collectBudgetAlerts } from "../services/budgets";
import { listOpenPending } from "../services/intake";
import { notifyOnce, type Sender } from "../services/notifications";
import { buildReport } from "../services/reports";
import { alertError } from "../services/alerts";
import { listDebts } from "../services/debts";
import { listGoals } from "../services/savings";
import { listSubscriptions, paySubscription } from "../services/subscriptions";
import { errorFields, createLogger, type Logger } from "../utils/logger";
import { budgetAlertMessage, reportText } from "./messages";
import { sendTelegramMessage } from "../services/telegramApi";

/**
 * One hourly UTC cron drives everything; each user's local time decides what is due.
 * Every outgoing event has a deterministic dedupe key, so re-running any hour is harmless.
 * Reports use a catch-up window (hour >= configured hour) so a missed run is recovered the same day.
 */

/** Local hour from which the "nothing recorded today" nudge may be sent. */
const EVENING_HOUR = 21;

interface CronUser {
  id: string;
  telegram_id: number;
  timezone: string;
  daily_report: number;
  weekly_report: number;
  monthly_report: number;
  report_hour: number;
  reminder_hour: number;
  subscription_reminders: number;
  evening_reminder: number;
}

export async function runUserTasks(db: Db, env: Env, log: Logger, u: CronUser, now: number, send: Sender) {
  const tz = u.timezone;
  const local = localParts(now, tz);
  const today = toLocalDate(now, tz);
  // Read once what is already handled, so later runs spend no D1 queries (50 per run) repeating it.
  const handled = new Set(
    (
      await db.all<{ dedupe_key: string }>(
        `SELECT dedupe_key FROM notifications WHERE user_id = ? AND status <> 'failed' AND created_at > ?`,
        u.id,
        Date.now() - 40 * 86_400_000,
      )
    ).map((n) => n.dedupe_key),
  );
  const notify = async (
    kind: string,
    title: string,
    body: string,
    dedupeKey: string,
    buttons?: Parameters<Sender>[3],
  ) => {
    if (handled.has(dedupeKey)) return;
    const input = { userId: u.id, telegramId: u.telegram_id, kind, title, body, dedupeKey, buttons };
    await notifyOnce(db, env, log, input, send);
  };
  const report = async (kind: string, title: string, range: DateRange, key: string) => {
    if (handled.has(key)) return;
    const r = await buildReport(db, u.id, range, tz);
    if (r.summary.count === 0 && kind === "daily_report") return;
    await notify(kind, title, reportText(r), key);
  };

  if (local.hour >= u.reminder_hour) {
    for (const s of await listSubscriptions(db, u.id, tz)) {
      if (s.status !== "active") continue;
      // Auto-record only when the user explicitly enabled it; catches up a bounded number of periods.
      if (s.autoRecord && s.daysUntilDue <= 0) {
        let due = s.nextDueDate;
        for (let i = 0; i < 12 && due <= today; i++) {
          try {
            const r = await paySubscription(db, { userId: u.id, source: "subscription" }, tz, s.id, {}, due);
            await notify(
              "subscription_auto",
              `Đã tự động ghi nhận: ${s.name}`,
              `${formatVnd(r.transaction.amount)} — kỳ ${due}. Kỳ tiếp: ${r.subscription.nextDueDate}.`,
              `subauto:${s.id}:${due}`,
            );
            due = r.subscription.nextDueDate;
          } catch (e) {
            log.warn("auto record failed", errorFields(e));
            await notify(
              "subscription_auto_failed",
              `⚠️ Không thể tự ghi nhận: ${s.name}`,
              `Kỳ ${due} chưa được ghi. Kiểm tra ví thanh toán và số dư.`,
              `subautofail:${s.id}:${due}`,
            );
            break;
          }
        }
        continue;
      }
      if (!u.subscription_reminders || !s.reminderDays.includes(s.daysUntilDue)) continue;
      const when = s.daysUntilDue === 0 ? "hôm nay" : `sau ${s.daysUntilDue} ngày`;
      await notify(
        "subscription_reminder",
        `${s.name} đến hạn ${when}`,
        `Số tiền: ${formatVnd(s.amount)}\nNgày: ${s.nextDueDate}`,
        `sub:${s.id}:${s.nextDueDate}:${s.daysUntilDue}`,
        [
          [
            { text: "Đã thanh toán", callback_data: `sp:${s.id}:${s.nextDueDate}` },
            { text: "Bỏ qua kỳ", callback_data: `ss:${s.id}:${s.nextDueDate}` },
          ],
        ],
      );
    }
    // Debts with a due date: 3 days and 1 day before, on the day, then every 3 days overdue (up to a month).
    if (u.subscription_reminders)
      for (const d of await listDebts(db, u.id, tz)) {
        const n = d.daysUntilDue;
        if (n === null || !(n === 3 || n === 1 || n === 0 || (n < 0 && n >= -30 && -n % 3 === 0))) continue;
        const when = n > 0 ? `còn ${n} ngày` : n === 0 ? "hạn hôm nay" : `quá hạn ${-n} ngày`;
        const lent = d.direction === "lent";
        await notify(
          "debt_reminder",
          lent ? `${d.person} nợ bạn ${formatVnd(d.remaining)}` : `Bạn nợ ${d.person} ${formatVnd(d.remaining)}`,
          `${when[0]!.toUpperCase()}${when.slice(1)} (${d.dueDate}).`,
          `debt:${d.id}:${d.dueDate}:${n}`,
          [
            [
              {
                text: lent ? `${d.person.slice(0, 18)} đã trả hết` : `Đã trả ${d.person.slice(0, 18)}`,
                callback_data: `dbp:${d.id}`,
              },
            ],
          ],
        );
      }
    for (const g of await listGoals(db, u.id)) {
      if (g.status !== "active" || !g.deadline) continue;
      if (g.deadline === addDays(today, 7) || g.deadline === today) {
        await notify(
          "saving_goal",
          `Mục tiêu “${g.name}” ${g.deadline === today ? "đến hạn hôm nay" : "còn 7 ngày"}`,
          `Đã tích lũy ${formatVnd(g.savedAmount)} / ${formatVnd(g.targetAmount)}. Còn thiếu ${formatVnd(g.remaining)}.`,
          `goal:${g.id}:${g.deadline}:${today}`,
        );
      }
    }
  }

  // Proposals made from phone notifications stay open for a day and then vanish: say so once a day.
  if (local.hour >= u.reminder_hour && !handled.has(`pending:${today}`)) {
    const waiting = await listOpenPending(db, u.id, 20, 3 * 3600_000);
    if (waiting.length)
      await notify(
        "pending_reminder",
        `Còn ${waiting.length} giao dịch chờ bạn xác nhận`,
        "Chúng sẽ tự hết hạn nếu không được lưu. Bấm nút dưới để xem và chọn Lưu hoặc Hủy.",
        `pending:${today}`,
        [[{ text: "Xem các khoản chờ", callback_data: "pnd:" }]],
      );
  }

  // 21:00 onwards: if today is still empty, one gentle question (only for people who use the book lately).
  if (u.evening_reminder && local.hour >= EVENING_HOUR && !handled.has(`evening:${today}`)) {
    const day = rangeFromDates(today, today, tz);
    const stats = await db.first<{ today_n: number; recent_n: number }>(
      `SELECT SUM(CASE WHEN occurred_at >= ?2 AND occurred_at < ?3 THEN 1 ELSE 0 END) AS today_n,
              COUNT(*) AS recent_n
       FROM transactions WHERE user_id = ?1 AND deleted_at IS NULL AND occurred_at >= ?4`,
      u.id,
      day.start,
      day.end,
      now - 14 * 86_400_000,
    );
    if (!stats?.today_n && stats?.recent_n)
      await notify(
        "evening_reminder",
        "Hôm nay bạn chưa ghi khoản nào",
        "Có khoản nào quên chưa ghi không? Nhắn như “cơm tối 45k” là xong. Nếu hôm nay không chi gì thì bỏ qua tin này.",
        `evening:${today}`,
        [[{ text: "Hôm nay không có gì", callback_data: "nn:ok" }]],
      );
  }

  if (local.hour >= u.report_hour) {
    if (u.daily_report)
      await report("daily_report", "Báo cáo ngày", rangeFromDates(today, today, tz), `daily:${today}`);
    if (u.weekly_report && local.weekday === 0) {
      const r = periodRange("week", now, tz);
      await report("weekly_report", "Báo cáo tuần", r, `weekly:${r.from}`);
    }
  }
  // Monthly report: 1st day of the following month, at the same hour as the other reports
  if (u.monthly_report && local.day === 1 && local.hour >= u.report_hour) {
    const r = rangeFromDates(addMonths(today, -1), addDays(today, -1), tz);
    await report("monthly_report", "Báo cáo tháng", r, `monthly:${r.from.slice(0, 7)}`);
  }

  // Reminders and reports are regenerated by later runs; one-off events are not, so resend failed ones.
  const failed = await db.all<{ kind: string; title: string; body: string; dedupe_key: string }>(
    `SELECT kind, title, body, dedupe_key FROM notifications
     WHERE user_id = ? AND status = 'failed' AND kind IN ('budget','subscription_auto','subscription_auto_failed') AND created_at > ? LIMIT 10`,
    u.id,
    Date.now() - 86_400_000,
  );
  for (const n of failed) await notify(n.kind, n.title, n.body, n.dedupe_key);

  for (const a of await collectBudgetAlerts(db, u.id, tz, now)) {
    const m = budgetAlertMessage(a);
    await notify("budget", m.title, m.body, m.dedupeKey);
  }
}

export async function cleanup(db: Db, now: number) {
  await db.batch([
    db.stmt(`DELETE FROM telegram_sessions WHERE expires_at < ?`, now),
    db.stmt(`DELETE FROM auth_sessions WHERE expires_at < ?`, now),
    db.stmt(`DELETE FROM pending_transactions WHERE expires_at < ?`, now - 86_400_000),
    db.stmt(`DELETE FROM processed_updates WHERE created_at < ?`, now - 7 * 86_400_000),
    db.stmt(`DELETE FROM idempotency_keys WHERE created_at < ?`, now - 86_400_000),
    db.stmt(`DELETE FROM rate_limits WHERE window_end < ?`, now),
    db.stmt(`DELETE FROM ai_cache WHERE expires_at < ?`, now),
    db.stmt(`DELETE FROM ingest_events WHERE created_at < ?`, now - 3_600_000),
    db.stmt(`DELETE FROM skipped_notifications WHERE created_at < ?`, now - 7 * 86_400_000),
    db.stmt(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ('cron_last_run', ?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?1, updated_at = ?2`,
      new Date(now).toISOString(),
      now,
    ),
  ]);
}

export async function runScheduled(env: Env, now: number, send: Sender = sendTelegramMessage) {
  const log = createLogger(env.LOG_LEVEL, { task: "cron" });
  const db = new Db(env.DB);
  await cleanup(db, now);
  if (!env.TELEGRAM_BOT_TOKEN) {
    log.warn("cron: telegram not configured, notifications skipped");
    return;
  }
  const users = await db.all<CronUser>(
    `SELECT u.id, u.telegram_id, s.timezone, s.daily_report, s.weekly_report, s.monthly_report, s.report_hour, s.reminder_hour, s.subscription_reminders, s.evening_reminder
     FROM users u JOIN user_settings s ON s.user_id = u.id WHERE u.status = 'active' ORDER BY u.created_at LIMIT 50`,
  );
  for (const u of users) {
    if (!isTelegramUserAllowed(env, u.telegram_id)) continue;
    try {
      await runUserTasks(db, env, log, u, now, send);
    } catch (e) {
      log.error("cron user task failed", errorFields(e));
      await alertError(db, env, log, { userId: u.id, telegramId: u.telegram_id }, "chạy nhắc nhở và báo cáo", e, send);
    }
  }
}
