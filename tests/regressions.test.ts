import { beforeEach, describe, expect, it, vi } from "vitest";
import { localDate, parseTransactionText, startOfLocalDay, toLocalDate } from "../packages/shared/src";
import { runScheduled } from "../apps/worker/src/cron/scheduler";
import { budgetSeries, createBudget } from "../apps/worker/src/services/budgets";
import { createCategory, updateCategory } from "../apps/worker/src/services/categories";
import { intake } from "../apps/worker/src/services/intake";
import { createTransaction } from "../apps/worker/src/services/ledger";
import {
  createSubscription,
  paySubscription,
  skipSubscription,
  updateSubscription,
} from "../apps/worker/src/services/subscriptions";
import { createWallet, updateWallet } from "../apps/worker/src/services/wallets";
import { mapDbError } from "../apps/worker/src/utils/errors";
import { createLogger } from "../apps/worker/src/utils/logger";
import { makeEnv, makeUser, TZ } from "./helpers/fixtures";

const TODAY = "2026-11-26";
let t: ReturnType<typeof makeEnv>;
let a: Awaited<ReturnType<typeof makeUser>>;
beforeEach(async () => {
  t = makeEnv();
  a = await makeUser(t.db);
});

describe("parser: income detection respects Vietnamese diacritics", () => {
  it.each([
    "ăn trưa như thường lệ 40k",
    "mua quà người thương 200k",
    "mua năng lượng 30k",
    "mua bao lì xì 20k",
    "trả lương giúp việc 2tr",
    "đóng tiền phụ cấp cho con 500k",
  ])("%s is an expense", (s) => expect(parseTransactionText(s, TODAY).items.map((i) => i.kind)).toEqual(["expense"]));
  it.each([
    "nhận lương 8tr",
    "lương tháng 11 8tr",
    "thưởng tết 2tr",
    "nhan luong 8tr",
    "được tặng 500k",
    "nhận 300k",
    "được lì xì 100k",
  ])("%s is income", (s) => expect(parseTransactionText(s, TODAY).items.map((i) => i.kind)).toEqual(["income"]));
});

describe("parser: other cases", () => {
  it("does not split an item name that contains 'và'", () => {
    const r = parseTransactionText("mua bánh và sữa 30k", TODAY);
    expect(r).toMatchObject({ items: [{ amount: 30_000, title: "Mua bánh và sữa" }], unresolved: [] });
  });
  it.each(["dây sạc 2m 50k", "mua 2 ti vi 5tr"])("does not read a measure word as millions/billions: %s", (s) => {
    const r = parseTransactionText(s, TODAY);
    expect(r.items.map((i) => i.amount)).toEqual([s.includes("tr") ? 5_000_000 : 50_000]);
  });
  it("rejects impossible calendar dates", () => {
    expect(localDate.safeParse("2026-02-31").success).toBe(false);
    expect(localDate.safeParse("2026-13-01").success).toBe(false);
    expect(localDate.safeParse("2028-02-29").success).toBe(true);
    expect(parseTransactionText("ăn 30k ngày 31/02", TODAY).items[0]!.date).toBe(TODAY);
  });
  it("removes an explicit date from the title", () =>
    expect(parseTransactionText("ăn phở 45k ngày 20/11", TODAY).items[0]).toMatchObject({
      title: "Ăn phở",
      date: "2026-11-20",
    }));
  it("/income and /expense force the transaction type", async () => {
    const log = createLogger("error");
    expect((await intake(t.db, t.env, log, a.user, "500k", "bot", {}, "income")).proposals).toMatchObject([
      { type: "income", amount: 500_000 },
    ]);
    expect(
      (await intake(t.db, t.env, log, a.user, "lương giúp việc 2tr", "bot", {}, "expense")).proposals,
    ).toMatchObject([{ type: "expense" }]);
  });
});

describe("monthly subscriptions keep their billing day", () => {
  const make = (nextDueDate: string, cycle: "monthly" | "quarterly" = "monthly") =>
    createSubscription(t.db, a.ctx, TZ, { name: "S", amount: 1000, cycle, nextDueDate, walletId: a.cash.id });
  it("31 Jan → 28 Feb → 31 Mar", async () => {
    const s = await make("2027-01-31");
    expect((await paySubscription(t.db, a.ctx, TZ, s.id)).subscription.nextDueDate).toBe("2027-02-28");
    expect((await skipSubscription(t.db, a.ctx, TZ, s.id)).nextDueDate).toBe("2027-03-31");
  });
  it("editing the due date changes the billing day", async () => {
    const s = await make("2027-01-31");
    await updateSubscription(t.db, a.ctx, TZ, s.id, { nextDueDate: "2027-04-15" });
    expect((await skipSubscription(t.db, a.ctx, TZ, s.id)).nextDueDate).toBe("2027-05-15");
  });
});

describe("integrity rules", () => {
  it("an archived wallet cannot become the default", async () => {
    const w = await createWallet(t.db, a.ctx, { name: "Old" });
    await updateWallet(t.db, a.ctx, w.id, { archived: true });
    await expect(updateWallet(t.db, a.ctx, w.id, { isDefault: true })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });
  it("categories stay at most two levels deep", async () => {
    const parent = await createCategory(t.db, a.ctx, { name: "P", kind: "expense" });
    await createCategory(t.db, a.ctx, { name: "C", kind: "expense", parentId: parent.id });
    await expect(updateCategory(t.db, a.ctx, parent.id, { parentId: a.cat("food") })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });
  it("a Telegram/network timeout is not reported as a database outage", () => {
    expect(mapDbError(new Error("Network request for 'sendMessage' failed: timeout"))).toBeNull();
    expect(mapDbError(new Error("D1_ERROR: Network connection lost"))?.code).toBe("DATABASE_UNAVAILABLE");
  });
  it("a budget alert that failed to send is retried by the next cron run, once", async () => {
    await createBudget(t.db, a.ctx, TZ, { name: "B", amount: 1000 });
    await createTransaction(t.db, a.user.id, { type: "expense", walletId: a.cash.id, amount: 900 }, { source: "test" });
    const at = startOfLocalDay(toLocalDate(Date.now(), TZ), TZ) + 12 * 3600_000;
    await runScheduled(t.env, at, async () => {
      throw new Error("telegram down");
    });
    const send = vi.fn(async () => {});
    await runScheduled(t.env, at + 3600_000, send);
    await runScheduled(t.env, at + 7200_000, send);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("budget series", () => {
  it("counts only the budget's category and is scoped to its owner", async () => {
    const budget = await createBudget(t.db, a.ctx, TZ, { name: "Ăn", amount: 100_000, categoryId: a.cat("food") });
    for (const [amount, key] of [
      [30_000, "food"],
      [70_000, "transport"],
    ] as const) {
      await createTransaction(
        t.db,
        a.user.id,
        { type: "expense", walletId: a.cash.id, amount, categoryId: a.cat(key) },
        { source: "test" },
      );
    }
    const points = await budgetSeries(t.db, a.user.id, budget.id, TZ);
    expect(points.reduce((n, p) => n + p.expense, 0)).toBe(30_000);
    await expect(budgetSeries(t.db, "someone-else", budget.id, TZ)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("partial updates only change the fields that were sent", () => {
  it("renaming a wallet keeps its other settings", async () => {
    const { db } = t;
    const w = await createWallet(db, a.ctx, {
      name: "W",
      type: "ewallet",
      icon: "smartphone",
      color: "#ff0000",
      includeInTotal: false,
      allowNegative: false,
    });
    expect(await updateWallet(db, a.ctx, w.id, { name: "W2" })).toMatchObject({
      name: "W2",
      type: "ewallet",
      icon: "smartphone",
      color: "#ff0000",
      includeInTotal: false,
      allowNegative: false,
    });
  });
  it("hiding a category keeps its icon and color", async () => {
    const { db } = t;
    const c = await createCategory(db, a.ctx, { name: "C", kind: "expense", icon: "car", color: "#00ff00" });
    expect(await updateCategory(db, a.ctx, c.id, { hidden: true })).toMatchObject({
      hidden: true,
      icon: "car",
      color: "#00ff00",
    });
  });
});
