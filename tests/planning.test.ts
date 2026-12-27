import { beforeEach, describe, expect, it, vi } from "vitest";
import { toLocalDate, addDays, startOfLocalDay } from "../packages/shared/src";
import { runScheduled } from "../apps/worker/src/cron/scheduler";
import { collectBudgetAlerts, createBudget, listBudgets } from "../apps/worker/src/services/budgets";
import { dashboard } from "../apps/worker/src/services/dashboard";
import { exportBackup, restoreBackup } from "../apps/worker/src/services/exports";
import { aiParseTransactions } from "../apps/worker/src/services/gemini";
import { confirmPending, intake } from "../apps/worker/src/services/intake";
import { createTransaction, ledgerBalance, listTransactions } from "../apps/worker/src/services/ledger";
import { contribute, createGoal, updateGoal } from "../apps/worker/src/services/savings";
import {
  createSubscription,
  getSubscription,
  nextDueDate,
  paySubscription,
  skipSubscription,
} from "../apps/worker/src/services/subscriptions";
import { buildReport, byTag, totalBalance } from "../apps/worker/src/services/reports";
import { listWallets } from "../apps/worker/src/services/wallets";
import { createLogger } from "../apps/worker/src/utils/logger";
import { periodRange } from "../packages/shared/src";
import { BOB, makeEnv, makeUser, TZ } from "./helpers/fixtures";

const log = createLogger("error");
let t: ReturnType<typeof makeEnv>;
let a: Awaited<ReturnType<typeof makeUser>>;
beforeEach(async () => {
  t = makeEnv();
  a = await makeUser(t.db);
});
const spend = (amount: number, categoryId?: string) =>
  createTransaction(t.db, a.user.id, { type: "expense", walletId: a.cash.id, amount, categoryId }, { source: "test" });
const today = () => toLocalDate(Date.now(), TZ);

describe("budgets", () => {
  it("computes usage and alerts each threshold exactly once", async () => {
    await createBudget(t.db, a.ctx, TZ, { name: "Ăn", amount: 100_000, categoryId: a.cat("food") });
    await spend(55_000, a.cat("food"));
    await spend(999_000, a.cat("transport"));
    expect((await listBudgets(t.db, a.user.id, TZ))[0]).toMatchObject({
      spent: 55_000,
      remaining: 45_000,
      percent: 55,
    });
    expect((await collectBudgetAlerts(t.db, a.user.id, TZ)).map((x) => x.threshold)).toEqual([50]);
    expect(await collectBudgetAlerts(t.db, a.user.id, TZ)).toEqual([]);
    await spend(50_000, a.cat("food"));
    expect((await collectBudgetAlerts(t.db, a.user.id, TZ)).map((x) => x.threshold)).toEqual([100]);
    expect(await collectBudgetAlerts(t.db, a.user.id, TZ)).toEqual([]);
  });
});

describe("savings", () => {
  it("tracks contributions without double counting assets, and blocks over-withdrawal", async () => {
    const g = await createGoal(t.db, a.ctx, TZ, { name: "Laptop", targetAmount: 1_000, color: "#000000" });
    const before = await totalBalance(t.db, a.user.id);
    await contribute(t.db, a.ctx, g.id, { amount: 1_000, direction: "deposit" }, "k1");
    expect(await contribute(t.db, a.ctx, g.id, { amount: 1_000, direction: "deposit" }, "k1")).toMatchObject({
      savedAmount: 1_000,
      status: "completed",
    });
    expect(await totalBalance(t.db, a.user.id)).toBe(before);
    await expect(contribute(t.db, a.ctx, g.id, { amount: 2_000, direction: "withdraw" })).rejects.toMatchObject({
      code: "INSUFFICIENT_BALANCE",
    });
    expect(await updateGoal(t.db, a.ctx, g.id, { name: "PC" })).toMatchObject({
      name: "PC",
      savedAmount: 1_000,
      color: "#000000",
    });
  });
});

describe("recurring payments", () => {
  const make = (over: object = {}) =>
    createSubscription(t.db, a.ctx, TZ, {
      name: "VPS",
      amount: 100_000,
      cycle: "monthly",
      nextDueDate: today(),
      walletId: a.cash.id,
      ...over,
    });

  it("advances due dates, clamping month ends", () => {
    expect(nextDueDate("2027-01-31", "monthly", null)).toBe("2027-02-28");
    expect(nextDueDate("2026-12-31", "weekly", null)).toBe("2027-01-07");
    expect(nextDueDate("2026-11-30", "quarterly", null)).toBe("2027-02-28");
    expect(nextDueDate("2026-01-01", "custom", 10)).toBe("2026-01-11");
  });

  it("creates an expense only on confirmation, once per period", async () => {
    const s = await make();
    expect((await listWallets(t.db, a.user.id))[0]!.balance).toBe(0);
    const results = await Promise.allSettled([
      paySubscription(t.db, a.ctx, TZ, s.id, {}, today()),
      paySubscription(t.db, a.ctx, TZ, s.id, {}, today()),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await listWallets(t.db, a.user.id))[0]!.balance).toBe(-100_000);
    await expect(paySubscription(t.db, a.ctx, TZ, s.id, {}, today())).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("skipping records no expense", async () => {
    const s = await make();
    const next = await skipSubscription(t.db, a.ctx, TZ, s.id, today());
    expect(next.nextDueDate).not.toBe(today());
    expect((await listWallets(t.db, a.user.id))[0]!.balance).toBe(0);
  });

  it("cron is idempotent, respects local time and auto-records only when enabled", async () => {
    const manual = await make({ name: "Manual" });
    const auto = await make({ name: "Auto", autoRecord: true, amount: 7_000 });
    await createBudget(t.db, a.ctx, TZ, { name: "Tổng", amount: 10_000 });
    const send = vi.fn(async () => {});
    const at = (hour: number) => startOfLocalDay(today(), TZ) + hour * 3600_000;
    await runScheduled(t.env, at(7), send);
    expect(send).not.toHaveBeenCalled();
    await runScheduled(t.env, at(8), send);
    const afterFirst = send.mock.calls.length;
    expect(afterFirst).toBeGreaterThan(0);
    await runScheduled(t.env, at(8), send);
    await runScheduled(t.env, at(9), send);
    expect(send.mock.calls.length).toBe(afterFirst);
    await runScheduled(t.env, at(21), send);
    const afterReport = send.mock.calls.length;
    await runScheduled(t.env, at(22), send);
    expect(send.mock.calls.length).toBe(afterReport);
    expect(
      (
        await listTransactions(t.db, a.user.id, { page: 1, pageSize: 10, sort: "occurred_at", order: "desc" })
      ).items.map((x) => x.amount),
    ).toEqual([7_000]);
    expect((await getSubscription(t.db, a.user.id, manual.id, TZ)).nextDueDate).toBe(today());
    expect((await getSubscription(t.db, a.user.id, auto.id, TZ)).nextDueDate > today()).toBe(true);
    const keys = await t.db.all<{ k: string }>("SELECT dedupe_key AS k FROM notifications");
    expect(new Set(keys.map((x) => x.k)).size).toBe(keys.length);
  });

  it("retries a failed notification later without duplicating a sent one", async () => {
    await make({ nextDueDate: addDays(today(), 3) });
    const at = startOfLocalDay(today(), TZ) + 9 * 3600_000;
    const failing = vi.fn(async () => {
      throw new Error("telegram down");
    });
    await runScheduled(t.env, at, failing);
    expect(failing).toHaveBeenCalledTimes(1);
    const send = vi.fn(async () => {});
    await runScheduled(t.env, at, send);
    await runScheduled(t.env, at, send);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("Gemini failure handling", () => {
  const aiEnv = () => ({
    ...t.env,
    AI_ENABLED: "true",
    GEMINI_API_KEY: "fake-key",
    GEMINI_MODEL: "configured-model",
    AI_MAX_REQUESTS_PER_DAY: "3",
  });
  const complex = "tối qua đi ăn với bạn hết 300k mình trả 100k thôi";
  const sleep = async () => {};

  it("retries 429/500/503 a bounded number of times, then falls back", async () => {
    for (const status of [429, 500, 503]) {
      const fetchFn = vi.fn(async () => new Response("x", { status }));
      expect(
        await aiParseTransactions(t.db, aiEnv(), log, a.user.id, `${complex} ${status}`, today(), [], [], {
          fetchFn: fetchFn as never,
          sleep,
        }),
      ).toEqual({ ok: false, reason: "unavailable" });
      expect(fetchFn).toHaveBeenCalledTimes(3);
    }
    expect(await aiParseTransactions(t.db, aiEnv(), log, a.user.id, "khác", today(), [], [], { sleep })).toEqual({
      ok: false,
      reason: "limit",
    });
  });

  it("rejects invalid output, and the bot pipeline keeps working", async () => {
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    const fetchFn = (async () =>
      Response.json({
        candidates: [{ content: { parts: [{ text: '{"items":[{"kind":"expense","amount":-5}]}' }] } }],
      })) as typeof fetch;
    const r = await intake(t.db, aiEnv(), log, a.user, complex, "bot", { fetchFn, sleep });
    expect(r.pendingId).toBeNull();
    expect(r.problems.join()).toMatch(/AI tạm thời không khả dụng/);
    expect((await intake(t.db, t.env, log, a.user, "cà phê 25k", "bot")).proposals).toHaveLength(1);
  });

  it("AI output is only a proposal until the user confirms", async () => {
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    const fetchFn = vi.fn(async () =>
      Response.json({
        candidates: [
          {
            content: {
              parts: [{ text: '{"items":[{"kind":"expense","amount":100000,"title":"Ăn tối","categoryKey":"food"}]}' }],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
      }),
    );
    const r = await intake(t.db, aiEnv(), log, a.user, complex, "bot", { fetchFn: fetchFn as never, sleep });
    expect(r).toMatchObject({ usedAi: true, proposals: [{ amount: 100_000 }] });
    expect((await listWallets(t.db, a.user.id))[0]!.balance).toBe(0);
    await confirmPending(t.db, a.user.id, r.pendingId!);
    expect((await listWallets(t.db, a.user.id))[0]!.balance).toBe(-100_000);
    await intake(t.db, aiEnv(), log, a.user, complex, "bot", { fetchFn: fetchFn as never, sleep });
    expect(fetchFn).toHaveBeenCalledTimes(1); // cached
    expect(await t.db.first("SELECT SUM(input_tokens) AS i, SUM(output_tokens) AS o FROM ai_usage")).toMatchObject({
      i: 10,
      o: 5,
    });
  });
});

describe("export and restore", () => {
  async function seed() {
    await createTransaction(
      t.db,
      a.user.id,
      { type: "income", walletId: a.bank.id, amount: 900_000, tags: ["lương"] },
      { source: "test" },
    );
    await createTransaction(
      t.db,
      a.user.id,
      { type: "transfer", walletId: a.bank.id, toWalletId: a.cash.id, amount: 200_000 },
      { source: "test" },
    );
    await spend(50_000, a.cat("food"));
    await createBudget(t.db, a.ctx, TZ, { name: "Tổng", amount: 100_000 });
    const g = await createGoal(t.db, a.ctx, TZ, { name: "G", targetAmount: 5_000 });
    await contribute(t.db, a.ctx, g.id, { amount: 1_000, direction: "deposit" });
    const s = await createSubscription(t.db, a.ctx, TZ, {
      name: "S",
      amount: 2_000,
      cycle: "yearly",
      nextDueDate: today(),
      walletId: a.cash.id,
    });
    await paySubscription(t.db, a.ctx, TZ, s.id);
  }
  const snapshot = async () => {
    const d = await dashboard(t.db, a.user.id, TZ, periodRange("month", Date.now(), TZ));
    return {
      totals: d.totals,
      categories: d.categories.map((c) => [c.name, c.total]),
      wallets: (await listWallets(t.db, a.user.id)).map((w) => [w.name, w.balance, w.isDefault]),
    };
  };

  it("round-trips all data through a JSON file", async () => {
    await seed();
    const before = await snapshot();
    const file = JSON.parse(JSON.stringify(await exportBackup(t.db, a.user.id)));
    await spend(1_234);
    await restoreBackup(t.db, a.ctx, file);
    expect(await snapshot()).toEqual(before);
    for (const w of await listWallets(t.db, a.user.id)) {
      const r = (await ledgerBalance(t.db, a.user.id, w.id))!;
      expect(r.stored).toBe(r.computed);
    }
  });

  it("a broken backup changes nothing, and cannot reference another user's rows", async () => {
    await seed();
    const before = await snapshot();
    const file = JSON.parse(JSON.stringify(await exportBackup(t.db, a.user.id)));
    const b = await makeUser(t.db, BOB);
    const evil = structuredClone(file);
    evil.data.transactions[0].wallet_id = b.cash.id;
    await expect(restoreBackup(t.db, a.ctx, evil)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const broken = structuredClone(file);
    broken.data.transactions[0].amount = -1;
    broken.data.transactions[0].type = "expense";
    await expect(restoreBackup(t.db, a.ctx, broken)).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
    // Bob restoring Alice's file gets fresh ids and never touches Alice's rows
    await restoreBackup(t.db, b.ctx, file);
    expect(await snapshot()).toEqual(before);
  });
});

describe("notification destination", () => {
  it("uses the group only when a single user is allowlisted", async () => {
    await createSubscription(t.db, a.ctx, TZ, { name: "VPS", amount: 1000, cycle: "monthly", nextDueDate: today() });
    const at = startOfLocalDay(today(), TZ) + 9 * 3600_000;
    const run = async (allowed: string) => {
      await t.db.run("DELETE FROM notifications");
      const targets: number[] = [];
      await runScheduled(
        { ...t.env, TELEGRAM_ALLOWED_USER_IDS: allowed, TELEGRAM_ALLOWED_GROUP_ID: "-100500" },
        at,
        async (_e, chat) => {
          targets.push(chat);
        },
      );
      return [...new Set(targets)];
    };
    expect(await run("1001")).toEqual([-100500]);
    expect(await run("1001,1002")).toEqual([1001]);
  });
});

describe("reports: tags and category deltas", () => {
  it("groups transactions by tag and computes parent-category change vs previous period", async () => {
    const cur = periodRange("month", Date.now(), TZ);
    const prevAt = cur.start - 86_400_000;
    await createTransaction(
      t.db,
      a.user.id,
      { type: "expense", walletId: a.cash.id, amount: 100_000, categoryId: a.cat("food"), occurredAt: prevAt },
      { source: "test" },
    );
    await createTransaction(
      t.db,
      a.user.id,
      {
        type: "expense",
        walletId: a.cash.id,
        amount: 150_000,
        categoryId: a.cat("food"),
        tags: ["dalat"],
        occurredAt: cur.start + 1000,
      },
      { source: "test" },
    );
    await createTransaction(
      t.db,
      a.user.id,
      {
        type: "refund",
        walletId: a.cash.id,
        amount: 20_000,
        categoryId: a.cat("food"),
        tags: ["dalat"],
        occurredAt: cur.start + 2000,
      },
      { source: "test" },
    );
    const tags = await byTag(t.db, a.user.id, cur.start, cur.end);
    expect(tags).toEqual([{ tag: "dalat", income: 0, expense: 130_000, net: -130_000, count: 2 }]);
    const report = await buildReport(t.db, a.user.id, cur, TZ);
    expect(report.topCategories[0]).toMatchObject({ total: 130_000, previousTotal: 100_000, change: 30 });
  });
});
