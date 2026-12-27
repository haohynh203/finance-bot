import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  addDays,
  localDate,
  parseTextSchema,
  periodQuerySchema,
  periodRange,
  rangeFromDates,
  toLocalDate,
  transactionQuerySchema,
  transactionUpdateSchema,
  walletReconcileSchema,
} from "@finance/shared";
import { Db } from "../database/db";
import type { AppEnv } from "../env";
import { csrfProtection, idempotency, ok, rateLimit, requireAuth } from "../middleware/core";
import { listAudit, type AuditCtx } from "../services/audit";
import {
  budgetSeries,
  collectBudgetAlerts,
  createBudget,
  deleteBudget,
  listBudgets,
  updateBudget,
} from "../services/budgets";
import { calendarEvents } from "../services/calendar";
import { createCategory, listCategories, updateCategory } from "../services/categories";
import { dashboard } from "../services/dashboard";
import { deleteAccount, exportBackup, restoreBackup, transactionsCsv } from "../services/exports";
import { aiUsageStats, isAiConfigured } from "../services/gemini";
import { cancelPending, confirmPending, intake } from "../services/intake";
import { createDebt, deleteDebt, listDebts, payDebt } from "../services/debts";
import {
  createTransaction,
  deleteTransaction,
  duplicateTransaction,
  getTransaction,
  listTransactions,
  restoreTransaction,
  updateTransaction,
} from "../services/ledger";
import { listNotifications, markAllRead, notifyOnce } from "../services/notifications";
import { buildReport, byTag, timeseries } from "../services/reports";
import { contribute, contributions, createGoal, deleteGoal, listGoals, updateGoal } from "../services/savings";
import { getSettings, updateSettings } from "../services/settings";
import {
  createSubscription,
  listSubscriptions,
  paymentHistory,
  paySubscription,
  skipSubscription,
  updateSubscription,
} from "../services/subscriptions";
import { createWallet, deleteWallet, getWallet, listWallets, reconcileWallet, updateWallet } from "../services/wallets";
import { budgetAlertMessage } from "../cron/messages";
import { AppError } from "../utils/errors";
import { createLogger, errorFields } from "../utils/logger";

export const api = new Hono<AppEnv>();
api.use("*", requireAuth, csrfProtection, rateLimit("api-write", 90, 60_000, true), idempotency);

const db = (c: Context<AppEnv>) => new Db(c.env.DB);
const uid = (c: Context<AppEnv>) => c.get("user").id;
const tz = (c: Context<AppEnv>) => c.get("user").timezone;
const actx = (c: Context<AppEnv>): AuditCtx => ({
  userId: uid(c),
  source: c.get("authVia") === "bearer" ? "miniapp" : "web",
  requestId: c.get("requestId"),
});
const body = async (c: Context<AppEnv>) => (await c.req.json()) as never;
const param = (c: Context<AppEnv>, name = "id") => c.req.param(name)!;

function range(c: Context<AppEnv>) {
  const q = periodQuerySchema.parse(c.req.query());
  const r = periodRange(q.period, Date.now(), tz(c), q.from && q.to ? { from: q.from, to: q.to } : undefined);
  if (r.end - r.start > 3 * 366 * 86_400_000) throw new AppError("VALIDATION_ERROR", "Khoảng thời gian tối đa 3 năm.");
  return r;
}

function txFilter(c: Context<AppEnv>) {
  const q = transactionQuerySchema.parse(c.req.query());
  return {
    ...q,
    includeDeleted: c.req.query("includeDeleted") === "true",
    start: q.from ? rangeFromDates(q.from, q.from, tz(c)).start : undefined,
    end: q.to ? rangeFromDates(q.to, q.to, tz(c)).end : undefined,
  };
}

/** Send budget alerts after a mutation without delaying or failing the request. */
function afterLedgerChange(c: Context<AppEnv>) {
  const d = db(c);
  const user = c.get("user");
  const log = createLogger(c.env.LOG_LEVEL, { requestId: c.get("requestId") });
  const task = (async () => {
    if (!c.env.TELEGRAM_BOT_TOKEN) return; // the hourly cron records and sends them once configured
    for (const a of await collectBudgetAlerts(d, user.id, user.timezone)) {
      await notifyOnce(d, c.env, log, {
        userId: user.id,
        telegramId: user.telegramId,
        kind: "budget",
        ...budgetAlertMessage(a),
      });
    }
  })().catch((e) => log.warn("budget alert failed", errorFields(e)));
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    /* no execution context (tests) */
  }
}

// Dashboard & calendar
api.get("/dashboard", async (c) => ok(c, await dashboard(db(c), uid(c), tz(c), range(c))));
api.get("/calendar", async (c) => {
  const q = z
    .object({ from: localDate, to: localDate })
    .refine((v) => v.from <= v.to && v.to <= addDays(v.from, 62), "Khoảng lịch tối đa 62 ngày")
    .parse(c.req.query());
  return ok(c, await calendarEvents(db(c), uid(c), tz(c), rangeFromDates(q.from, q.to, tz(c))));
});

// Wallets
api.get("/wallets", async (c) => ok(c, await listWallets(db(c), uid(c), c.req.query("includeArchived") === "true")));
api.post("/wallets", async (c) => ok(c, await createWallet(db(c), actx(c), await body(c)), 201));
api.get("/wallets/:id", async (c) => ok(c, await getWallet(db(c), uid(c), param(c))));
api.patch("/wallets/:id", async (c) => ok(c, await updateWallet(db(c), actx(c), param(c), await body(c))));
api.delete("/wallets/:id", async (c) => {
  await deleteWallet(db(c), actx(c), param(c));
  return ok(c, { deleted: true });
});
api.post("/wallets/:id/reconcile", async (c) => {
  const i = walletReconcileSchema.parse(await body(c));
  return ok(c, await reconcileWallet(db(c), actx(c), param(c), i.actualBalance, i.note));
});

// Categories
api.get("/categories", async (c) => ok(c, await listCategories(db(c), uid(c))));
api.post("/categories", async (c) => ok(c, await createCategory(db(c), actx(c), await body(c)), 201));
api.patch("/categories/:id", async (c) => ok(c, await updateCategory(db(c), actx(c), param(c), await body(c))));

// Transactions
api.get("/transactions", async (c) => ok(c, await listTransactions(db(c), uid(c), txFilter(c))));
api.post("/transactions", async (c) => {
  const idem = c.req.header("idempotency-key");
  const r = await createTransaction(db(c), uid(c), await body(c), {
    source: actx(c).source,
    idempotencyKey: idem ? `api:${idem}` : null,
    requestId: c.get("requestId"),
  });
  afterLedgerChange(c);
  return ok(c, r.tx, r.created ? 201 : 200);
});
api.post("/transactions/parse", rateLimit("parse", 20), async (c) => {
  const { text } = parseTextSchema.parse(await body(c));
  return ok(c, await intake(db(c), c.env, createLogger(c.env.LOG_LEVEL), c.get("user"), text, actx(c).source));
});
api.post("/transactions/pending/:id/confirm", async (c) => {
  const saved = await confirmPending(db(c), uid(c), param(c), c.get("requestId"));
  afterLedgerChange(c);
  return ok(c, saved);
});
api.post("/transactions/pending/:id/cancel", async (c) => {
  await cancelPending(db(c), uid(c), param(c));
  return ok(c, { cancelled: true });
});
api.get("/transactions/:id", async (c) => ok(c, await getTransaction(db(c), uid(c), param(c))));
api.get("/transactions/:id/history", async (c) => {
  await getTransaction(db(c), uid(c), param(c));
  return ok(c, await listAudit(db(c), uid(c), "transaction", param(c)));
});
api.patch("/transactions/:id", async (c) => {
  const raw = (await body(c)) as { version?: unknown };
  const patch = transactionUpdateSchema.parse(raw);
  const r = await updateTransaction(db(c), uid(c), param(c), patch, {
    ...actx(c),
    expectedVersion: typeof raw.version === "number" ? raw.version : undefined,
  });
  afterLedgerChange(c);
  return ok(c, r);
});
api.delete("/transactions/:id", async (c) => ok(c, await deleteTransaction(db(c), uid(c), param(c), actx(c))));
api.post("/transactions/:id/restore", async (c) => ok(c, await restoreTransaction(db(c), uid(c), param(c), actx(c))));
api.post("/transactions/:id/duplicate", async (c) => {
  const r = await duplicateTransaction(db(c), uid(c), param(c), {
    source: actx(c).source,
    requestId: c.get("requestId"),
  });
  afterLedgerChange(c);
  return ok(c, r.tx, 201);
});

// Budgets
api.get("/budgets", async (c) => ok(c, await listBudgets(db(c), uid(c), tz(c))));
api.get("/budgets/:id/series", async (c) => ok(c, await budgetSeries(db(c), uid(c), param(c), tz(c))));
api.post("/budgets", async (c) => ok(c, await createBudget(db(c), actx(c), tz(c), await body(c)), 201));
api.patch("/budgets/:id", async (c) => ok(c, await updateBudget(db(c), actx(c), tz(c), param(c), await body(c))));
api.delete("/budgets/:id", async (c) => {
  await deleteBudget(db(c), actx(c), param(c));
  return ok(c, { deleted: true });
});

// Savings
api.get("/savings", async (c) => ok(c, await listGoals(db(c), uid(c), c.req.query("includeArchived") === "true")));
api.post("/savings", async (c) => ok(c, await createGoal(db(c), actx(c), tz(c), await body(c)), 201));
api.patch("/savings/:id", async (c) => ok(c, await updateGoal(db(c), actx(c), param(c), await body(c))));
api.delete("/savings/:id", async (c) => {
  await deleteGoal(db(c), actx(c), param(c));
  return ok(c, { deleted: true });
});
api.get("/savings/:id/contributions", async (c) => ok(c, await contributions(db(c), uid(c), param(c))));
api.post("/savings/:id/contributions", async (c) =>
  ok(c, await contribute(db(c), actx(c), param(c), await body(c), c.req.header("idempotency-key")), 201),
);

// Subscriptions
api.get("/subscriptions", async (c) => ok(c, await listSubscriptions(db(c), uid(c), tz(c))));
api.post("/subscriptions", async (c) => ok(c, await createSubscription(db(c), actx(c), tz(c), await body(c)), 201));
api.patch("/subscriptions/:id", async (c) =>
  ok(c, await updateSubscription(db(c), actx(c), tz(c), param(c), await body(c))),
);
api.get("/subscriptions/:id/payments", async (c) => ok(c, await paymentHistory(db(c), uid(c), param(c))));
const dueSchema = z.object({
  dueDate: localDate,
  walletId: z.string().max(64).optional(),
  amount: z.number().int().positive().optional(),
});
api.post("/subscriptions/:id/pay", async (c) => {
  const { dueDate, ...rest } = dueSchema.parse(await body(c));
  const r = await paySubscription(db(c), actx(c), tz(c), param(c), rest, dueDate);
  afterLedgerChange(c);
  return ok(c, r);
});
api.post("/subscriptions/:id/skip", async (c) =>
  ok(c, await skipSubscription(db(c), actx(c), tz(c), param(c), dueSchema.parse(await body(c)).dueDate)),
);

// Debts: a book of their own (no wallet changes); a matching bank transaction is linked, not duplicated
api.get("/debts", async (c) => ok(c, await listDebts(db(c), uid(c), tz(c), c.req.query("all") === "1")));
api.post("/debts", async (c) => ok(c, await createDebt(db(c), actx(c), tz(c), await body(c)), 201));
api.post("/debts/:id/pay", async (c) => ok(c, (await payDebt(db(c), actx(c), tz(c), param(c), await body(c))).debt));
api.delete("/debts/:id", async (c) => {
  await deleteDebt(db(c), actx(c), param(c));
  return ok(c, { deleted: true });
});

// Reports
api.get("/reports", async (c) => {
  const r = range(c);
  const [report, series, tags, budgets, subs, goals] = await Promise.all([
    buildReport(db(c), uid(c), r, tz(c)),
    timeseries(db(c), uid(c), r, tz(c)),
    byTag(db(c), uid(c), r.start, r.end),
    listBudgets(db(c), uid(c), tz(c)),
    listSubscriptions(db(c), uid(c), tz(c)),
    listGoals(db(c), uid(c)),
  ]);
  return ok(c, { ...report, series, tags, budgets, subscriptions: subs, goals });
});

// Notifications
api.get("/notifications", async (c) => ok(c, await listNotifications(db(c), uid(c))));
api.post("/notifications/read-all", async (c) => ok(c, { updated: await markAllRead(db(c), uid(c)) }));

// Settings
api.get("/settings", async (c) => ok(c, { ...(await getSettings(db(c), uid(c))), aiAvailable: isAiConfigured(c.env) }));
api.patch("/settings", async (c) =>
  ok(c, { ...(await updateSettings(db(c), actx(c), await body(c))), aiAvailable: isAiConfigured(c.env) }),
);
api.get("/settings/ai-usage", async (c) => ok(c, await aiUsageStats(db(c), uid(c))));
api.post("/settings/delete-account", async (c) => {
  z.object({ confirm: z.literal("XOA TAT CA") }).parse(await body(c));
  await deleteAccount(db(c), uid(c));
  return ok(c, { deleted: true });
});

// Export / backup
const download = (content: string, type: string, name: string) =>
  new Response(content, { headers: { "content-type": type, "content-disposition": `attachment; filename="${name}"` } });
api.get("/export/transactions.csv", async (c) => {
  const r = await transactionsCsv(db(c), uid(c), tz(c), txFilter(c));
  const res = download(r.csv, "text/csv; charset=utf-8", `finance-${toLocalDate(Date.now(), tz(c))}.csv`);
  if (r.truncated) res.headers.set("x-truncated", "true");
  return res;
});
api.get("/export/backup.json", async (c) =>
  download(
    JSON.stringify(await exportBackup(db(c), uid(c))),
    "application/json",
    `finance-backup-${toLocalDate(Date.now(), tz(c))}.json`,
  ),
);
api.post("/export/restore", rateLimit("restore", 3), async (c) => {
  const text = await c.req.text();
  if (text.length > 3_000_000) throw new AppError("VALIDATION_ERROR", "Tệp sao lưu quá lớn.");
  return ok(c, await restoreBackup(db(c), actx(c), JSON.parse(text)));
});
