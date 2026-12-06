import { z } from "zod";
import { BILLING_CYCLES, TRANSACTION_TYPES, WALLET_TYPES } from "./constants";
import { isRealDate, PERIODS } from "./dates";

/** Shared request validation (used by the Worker API and the web client). */

const money = z
  .number()
  .int()
  .refine((n) => Math.abs(n) <= 1e15, "Số tiền quá lớn");
const positiveMoney = money.refine((n) => n > 0, "Số tiền phải lớn hơn 0");
export const localDate = z.string().refine(isRealDate, "Ngày không hợp lệ (YYYY-MM-DD)");
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Màu không hợp lệ");
const icon = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9-]+$/);
const id = z.string().min(1).max(64);
const text = (max: number) => z.string().trim().max(max);

export const walletCreateSchema = z.object({
  name: text(60).min(1),
  type: z.enum(WALLET_TYPES).default("cash"),
  icon: icon.default("wallet"),
  color: hexColor.default("#6366f1"),
  initialBalance: money.default(0),
  currency: z.string().length(3).default("VND"),
  note: text(500).optional().nullable(),
  includeInTotal: z.boolean().default(true),
  allowNegative: z.boolean().default(true),
  isDefault: z.boolean().optional(),
});
export const walletUpdateSchema = walletCreateSchema.omit({ initialBalance: true, currency: true }).partial().extend({
  archived: z.boolean().optional(),
});
export const walletReconcileSchema = z.object({ actualBalance: money, note: text(200).optional() });

export const transactionCreateSchema = z
  .object({
    type: z.enum(TRANSACTION_TYPES),
    walletId: id,
    toWalletId: id.optional().nullable(),
    amount: money,
    categoryId: id.optional().nullable(),
    title: text(120).default(""),
    note: text(1000).optional().nullable(),
    occurredAt: z.number().int().positive().optional(),
    tags: z.array(text(30).min(1)).max(10).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.type === "transfer") {
      if (!v.toWalletId) ctx.addIssue({ code: "custom", path: ["toWalletId"], message: "Chọn ví nhận" });
      else if (v.toWalletId === v.walletId)
        ctx.addIssue({ code: "custom", path: ["toWalletId"], message: "Ví nhận phải khác ví nguồn" });
    }
    if (v.type === "adjustment" ? v.amount === 0 : v.amount <= 0) {
      ctx.addIssue({ code: "custom", path: ["amount"], message: "Số tiền không hợp lệ" });
    }
  });
export type TransactionCreateInput = z.infer<typeof transactionCreateSchema>;

export const transactionUpdateSchema = z.object({
  walletId: id.optional(),
  toWalletId: id.optional().nullable(),
  amount: money.optional(),
  categoryId: id.optional().nullable(),
  title: text(120).optional(),
  note: text(1000).optional().nullable(),
  occurredAt: z.number().int().positive().optional(),
  tags: z.array(text(30).min(1)).max(10).optional(),
});

export const transactionQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: text(100).optional(),
  type: z.enum(TRANSACTION_TYPES).optional(),
  walletId: id.optional(),
  categoryId: id.optional(),
  from: localDate.optional(),
  to: localDate.optional(),
  sort: z.enum(["occurred_at", "amount", "created_at"]).default("occurred_at"),
  order: z.enum(["asc", "desc"]).default("desc"),
  includeDeleted: z.coerce.boolean().default(false),
});

export const categoryCreateSchema = z.object({
  name: text(50).min(1),
  kind: z.enum(["income", "expense"]),
  icon: icon.default("tag"),
  color: hexColor.default("#94a3b8"),
  parentId: id.optional().nullable(),
});
export const categoryUpdateSchema = categoryCreateSchema
  .omit({ kind: true })
  .partial()
  .extend({ hidden: z.boolean().optional() });

const thresholds = z.array(z.number().int().min(1).max(200)).max(5);
export const budgetCreateSchema = z
  .object({
    name: text(60).min(1),
    categoryId: id.optional().nullable(),
    amount: positiveMoney,
    period: z.enum(["monthly", "custom"]).default("monthly"),
    startDate: localDate.optional().nullable(),
    endDate: localDate.optional().nullable(),
    alertThresholds: thresholds.default([50, 80, 100]),
    alertsEnabled: z.boolean().default(true),
  })
  .refine((v) => v.period !== "custom" || (v.startDate && v.endDate && v.startDate <= v.endDate), {
    message: "Ngân sách tùy chỉnh cần ngày bắt đầu và kết thúc hợp lệ",
    path: ["endDate"],
  });
export const budgetUpdateSchema = z.object({
  name: text(60).min(1).optional(),
  amount: positiveMoney.optional(),
  alertThresholds: thresholds.optional(),
  alertsEnabled: z.boolean().optional(),
  archived: z.boolean().optional(),
});

export const savingGoalCreateSchema = z.object({
  name: text(60).min(1),
  targetAmount: positiveMoney,
  startDate: localDate.optional(),
  deadline: localDate.optional().nullable(),
  icon: icon.default("piggy-bank"),
  color: hexColor.default("#10b981"),
  note: text(500).optional().nullable(),
});
export const savingGoalUpdateSchema = savingGoalCreateSchema.partial().extend({
  status: z.enum(["active", "completed", "archived"]).optional(),
});
export const savingContributionSchema = z.object({
  amount: positiveMoney,
  direction: z.enum(["deposit", "withdraw"]),
  note: text(200).optional().nullable(),
});

export const subscriptionCreateSchema = z
  .object({
    name: text(60).min(1),
    amount: positiveMoney,
    currency: z.string().length(3).default("VND"),
    cycle: z.enum(BILLING_CYCLES),
    customDays: z.number().int().min(1).max(3650).optional().nullable(),
    nextDueDate: localDate,
    walletId: id.optional().nullable(),
    categoryId: id.optional().nullable(),
    autoRecord: z.boolean().default(false),
    reminderDays: z.array(z.number().int().min(0).max(30)).max(6).default([7, 3, 1, 0]),
    manageUrl: z
      .string()
      .url()
      .max(300)
      .refine((u) => /^https?:\/\//.test(u), "Chỉ chấp nhận http(s)")
      .optional()
      .nullable(),
    note: text(500).optional().nullable(),
  })
  .refine((v) => v.cycle !== "custom" || !!v.customDays, {
    message: "Chu kỳ tùy chỉnh cần số ngày",
    path: ["customDays"],
  });
export const subscriptionUpdateSchema = z.object({
  name: text(60).min(1).optional(),
  amount: positiveMoney.optional(),
  cycle: z.enum(BILLING_CYCLES).optional(),
  customDays: z.number().int().min(1).max(3650).optional().nullable(),
  nextDueDate: localDate.optional(),
  walletId: id.optional().nullable(),
  categoryId: id.optional().nullable(),
  autoRecord: z.boolean().optional(),
  reminderDays: z.array(z.number().int().min(0).max(30)).max(6).optional(),
  manageUrl: z
    .string()
    .url()
    .max(300)
    .refine((u) => /^https?:\/\//.test(u))
    .optional()
    .nullable(),
  note: text(500).optional().nullable(),
  status: z.enum(["active", "paused", "cancelled"]).optional(),
});
export const subscriptionPaySchema = z.object({ walletId: id.optional(), amount: positiveMoney.optional() });

export const settingsUpdateSchema = z.object({
  timezone: z.string().max(64).optional(),
  aiEnabled: z.boolean().optional(),
  dailyReport: z.boolean().optional(),
  weeklyReport: z.boolean().optional(),
  monthlyReport: z.boolean().optional(),
  reportHour: z.number().int().min(0).max(23).optional(),
  reminderHour: z.number().int().min(0).max(23).optional(),
  budgetAlerts: z.boolean().optional(),
  subscriptionReminders: z.boolean().optional(),
  eveningReminder: z.boolean().optional(),
  theme: z.enum(["system", "light", "dark"]).optional(),
});

export const debtCreateSchema = z.object({
  person: text(60).min(1),
  direction: z.enum(["lent", "borrowed"]),
  amount: positiveMoney,
  dueDate: localDate.optional().nullable(),
  note: text(200).optional().nullable(),
});
export const debtPaySchema = z.object({
  amount: positiveMoney.optional(),
});

export const periodQuerySchema = z
  .object({
    period: z.enum(PERIODS).default("month"),
    from: localDate.optional(),
    to: localDate.optional(),
  })
  .refine((v) => v.period !== "custom" || (v.from && v.to && v.from <= v.to), {
    message: "Khoảng thời gian không hợp lệ",
  });

export const parseTextSchema = z.object({ text: text(500).min(1) });

/**
 * Zod 4 applies .default() even inside .partial(), so a PATCH would silently reset omitted fields.
 * Always parse PATCH bodies with this: only keys the caller actually sent survive.
 */
export function parsePartial<T extends z.ZodType<object>>(schema: T, raw: unknown): Partial<z.output<T>> {
  const parsed = schema.parse(raw) as Record<string, unknown>;
  const sent = new Set(Object.keys((raw ?? {}) as object));
  return Object.fromEntries(Object.entries(parsed).filter(([k]) => sent.has(k))) as Partial<z.output<T>>;
}
