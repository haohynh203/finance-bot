import { beforeEach, describe, expect, it } from "vitest";
import { periodRange } from "../packages/shared/src";
import {
  createTransaction,
  deleteTransaction,
  duplicateTransaction,
  ledgerBalance,
  listTransactions,
  restoreTransaction,
  updateTransaction,
} from "../apps/worker/src/services/ledger";
import { buildReport, summary, totalBalance } from "../apps/worker/src/services/reports";
import { createWallet, getWallet, reconcileWallet } from "../apps/worker/src/services/wallets";
import { listAudit } from "../apps/worker/src/services/audit";
import { makeEnv, makeUser, TZ } from "./helpers/fixtures";

describe("ledger", () => {
  let t: ReturnType<typeof makeEnv>;
  let a: Awaited<ReturnType<typeof makeUser>>;
  beforeEach(async () => {
    t = makeEnv();
    a = await makeUser(t.db);
  });

  const bal = async (id: string) => (await getWallet(t.db, a.user.id, id)).balance;
  const add = (over: object, key?: string) =>
    createTransaction(
      t.db,
      a.user.id,
      { type: "expense", walletId: a.cash.id, amount: 1000, ...over },
      { source: "test", idempotencyKey: key },
    );
  async function assertConsistent() {
    for (const id of [a.cash.id, a.bank.id]) {
      const r = (await ledgerBalance(t.db, a.user.id, id))!;
      expect(r.stored).toBe(r.computed);
    }
  }
  const month = () => {
    const r = periodRange("month", Date.now(), TZ);
    return summary(t.db, a.user.id, r.start, r.end);
  };

  it("records income and expense with exact balances", async () => {
    await add({ type: "income", amount: 8_000_000, categoryId: a.cat("salary") });
    await add({ amount: 45_000, categoryId: a.cat("food") });
    expect(await bal(a.cash.id)).toBe(7_955_000);
    expect(await month()).toMatchObject({ income: 8_000_000, expense: 45_000, net: 7_955_000 });
    await assertConsistent();
  });

  it("transfers move money without counting as income or expense", async () => {
    await add({ type: "transfer", walletId: a.bank.id, toWalletId: a.cash.id, amount: 500_000 });
    expect([await bal(a.bank.id), await bal(a.cash.id)]).toEqual([-500_000, 500_000]);
    expect(await month()).toMatchObject({ income: 0, expense: 0 });
    expect(await totalBalance(t.db, a.user.id)).toBe(0);
    await assertConsistent();
  });

  it("refunds reduce expense; adjustments are excluded from statistics", async () => {
    await add({ amount: 100_000 });
    await add({ type: "refund", amount: 30_000 });
    await reconcileWallet(t.db, a.ctx, a.cash.id, 1_000_000);
    expect(await bal(a.cash.id)).toBe(1_000_000);
    expect(await month()).toMatchObject({ income: 0, expense: 70_000 });
    await assertConsistent();
  });

  it("edits re-apply the effect, including moving wallets", async () => {
    const { tx } = await add({ amount: 10_000 });
    await updateTransaction(t.db, a.user.id, tx.id, { amount: 25_000, walletId: a.bank.id }, { source: "test" });
    expect([await bal(a.cash.id), await bal(a.bank.id)]).toEqual([0, -25_000]);
    await assertConsistent();
    const history = await listAudit(t.db, a.user.id, "transaction", tx.id);
    expect(history.map((h) => h.action).sort()).toEqual(["create", "update"]);
  });

  it("delete and restore are idempotent", async () => {
    const { tx } = await add({ type: "transfer", toWalletId: a.bank.id, amount: 70_000 });
    await deleteTransaction(t.db, a.user.id, tx.id, { source: "test" });
    await deleteTransaction(t.db, a.user.id, tx.id, { source: "test" });
    expect([await bal(a.cash.id), await bal(a.bank.id)]).toEqual([0, 0]);
    await restoreTransaction(t.db, a.user.id, tx.id, { source: "test" });
    await restoreTransaction(t.db, a.user.id, tx.id, { source: "test" });
    expect([await bal(a.cash.id), await bal(a.bank.id)]).toEqual([-70_000, 70_000]);
    await assertConsistent();
  });

  it("concurrent double delete never double-reverses", async () => {
    const { tx } = await add({ amount: 5_000 });
    await Promise.all([1, 2, 3].map(() => deleteTransaction(t.db, a.user.id, tx.id, { source: "test" })));
    expect(await bal(a.cash.id)).toBe(0);
  });

  it("duplicates a transaction", async () => {
    const { tx } = await add({ amount: 12_000, title: "Cà phê", tags: ["Sáng"] });
    const copy = await duplicateTransaction(t.db, a.user.id, tx.id, { source: "test" });
    expect(copy.tx).toMatchObject({ title: "Cà phê", amount: 12_000, tags: ["sáng"] });
    expect(await bal(a.cash.id)).toBe(-24_000);
  });

  it("the same idempotency key records once", async () => {
    const first = await add({ amount: 9_000 }, "key-1");
    const second = await add({ amount: 9_000 }, "key-1");
    expect(second).toMatchObject({ created: false, tx: { id: first.tx.id } });
    expect(await bal(a.cash.id)).toBe(-9_000);
  });

  it("rolls back everything when any statement in the batch fails", async () => {
    t.d1.failOn = /INSERT INTO audit_logs/;
    await expect(add({ amount: 9_000, tags: ["x"] })).rejects.toMatchObject({ code: "DATABASE_UNAVAILABLE" });
    t.d1.failOn = null;
    expect(await bal(a.cash.id)).toBe(0);
    expect(
      (await listTransactions(t.db, a.user.id, { page: 1, pageSize: 10, sort: "occurred_at", order: "desc" })).total,
    ).toBe(0);
  });

  it("blocks overdraft on non-negative wallets for create, edit and delete", async () => {
    const strict = await createWallet(t.db, a.ctx, { name: "Strict", initialBalance: 10_000, allowNegative: false });
    await expect(add({ walletId: strict.id, amount: 10_001 })).rejects.toMatchObject({ code: "INSUFFICIENT_BALANCE" });
    const { tx } = await add({ walletId: strict.id, amount: 10_000 });
    await expect(
      updateTransaction(t.db, a.user.id, tx.id, { amount: 20_000 }, { source: "test" }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_BALANCE" });
    const income = await add({ type: "income", walletId: strict.id, amount: 5_000 });
    await add({ walletId: strict.id, amount: 5_000 });
    await expect(deleteTransaction(t.db, a.user.id, income.tx.id, { source: "test" })).rejects.toMatchObject({
      code: "INSUFFICIENT_BALANCE",
    });
    expect(await bal(strict.id)).toBe(0);
  });

  it("allows editing a spend on a non-negative wallet when the final balance is valid", async () => {
    const strict = await createWallet(t.db, a.ctx, { name: "Strict", initialBalance: 10_000, allowNegative: false });
    const income = await add({ type: "income", walletId: strict.id, amount: 5_000 });
    await add({ walletId: strict.id, amount: 14_000 });
    // Final balance is valid (10 000 + 6 000 - 14 000 = 2 000) even though reversing first dips below zero.
    await updateTransaction(t.db, a.user.id, income.tx.id, { amount: 6_000 }, { source: "test" });
    expect(await bal(strict.id)).toBe(2_000);
  });

  it("rejects invalid amounts and mismatched categories", async () => {
    await expect(add({ amount: 10.5 })).rejects.toThrow();
    await expect(add({ amount: -1 })).rejects.toThrow();
    await expect(add({ categoryId: a.cat("salary") })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("searches, filters, paginates and builds a monthly report", async () => {
    await add({ amount: 45_000, title: "Phở bò", categoryId: a.cat("food") });
    await add({ amount: 50_000, title: "Xăng", categoryId: a.cat("transport") });
    await add({ amount: 20_000, title: "100% nước", categoryId: a.cat("food") });
    const base = { page: 1, pageSize: 2, sort: "amount" as const, order: "desc" as const };
    const all = await listTransactions(t.db, a.user.id, base);
    expect([all.total, all.items.map((x) => x.amount)]).toEqual([3, [50_000, 45_000]]);
    expect((await listTransactions(t.db, a.user.id, { ...base, q: "%" })).total).toBe(1);
    expect((await listTransactions(t.db, a.user.id, { ...base, categoryId: a.cat("food") })).total).toBe(2);
    const r = await buildReport(t.db, a.user.id, periodRange("month", Date.now(), TZ), TZ);
    expect(r.summary.expense).toBe(115_000);
    expect(r.topCategories.map((c) => [c.name, c.total])).toEqual([
      ["Ăn uống", 65_000],
      ["Di chuyển", 50_000],
    ]);
  });
});
