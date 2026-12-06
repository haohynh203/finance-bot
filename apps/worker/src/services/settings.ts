import { isValidTimeZone, settingsUpdateSchema } from "@finance/shared";
import type { z } from "zod";
import { b2i, bool, type Db, type Param } from "../database/db";
import { AppError } from "../utils/errors";
import { auditStmt, type AuditCtx } from "./audit";

const COLS = {
  timezone: "timezone",
  aiEnabled: "ai_enabled",
  dailyReport: "daily_report",
  weeklyReport: "weekly_report",
  monthlyReport: "monthly_report",
  reportHour: "report_hour",
  reminderHour: "reminder_hour",
  budgetAlerts: "budget_alerts",
  subscriptionReminders: "subscription_reminders",
  eveningReminder: "evening_reminder",
  theme: "theme",
} as const;

export async function getSettings(db: Db, userId: string) {
  const r = (await db.first<Record<string, Param>>(`SELECT * FROM user_settings WHERE user_id = ?`, userId))!;
  return {
    timezone: String(r.timezone),
    currency: String(r.currency),
    aiEnabled: bool(r.ai_enabled),
    dailyReport: bool(r.daily_report),
    weeklyReport: bool(r.weekly_report),
    monthlyReport: bool(r.monthly_report),
    reportHour: Number(r.report_hour),
    reminderHour: Number(r.reminder_hour),
    budgetAlerts: bool(r.budget_alerts),
    subscriptionReminders: bool(r.subscription_reminders),
    eveningReminder: bool(r.evening_reminder),
    theme: String(r.theme),
  };
}
export type SettingsDto = Awaited<ReturnType<typeof getSettings>>;

export async function updateSettings(db: Db, ctx: AuditCtx, raw: z.input<typeof settingsUpdateSchema>) {
  const input = settingsUpdateSchema.parse(raw);
  if (input.timezone && !isValidTimeZone(input.timezone))
    throw new AppError("VALIDATION_ERROR", "Múi giờ không hợp lệ.");
  const sets: string[] = [];
  const params: Param[] = [];
  for (const [k, col] of Object.entries(COLS)) {
    const v = input[k as keyof typeof COLS];
    if (v === undefined) continue;
    sets.push(`${col} = ?`);
    params.push(typeof v === "boolean" ? b2i(v) : v);
  }
  if (sets.length) {
    await db.batch([
      db.stmt(
        `UPDATE user_settings SET ${sets.join(", ")}, updated_at = ? WHERE user_id = ?`,
        ...params,
        Date.now(),
        ctx.userId,
      ),
      auditStmt(db, ctx, "update", "settings", ctx.userId, undefined, input),
    ]);
  }
  return getSettings(db, ctx.userId);
}
