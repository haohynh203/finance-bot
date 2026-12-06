import { describe, expect, it } from "vitest";
import { createDebt, deleteDebt, findOpenDebt, listDebts, payDebt } from "../apps/worker/src/services/debts";
import { createTransaction } from "../apps/worker/src/services/ledger";
import { buildReport } from "../apps/worker/src/services/reports";
import { listWallets } from "../apps/worker/src/services/wallets";
import { periodRange } from "@finance/shared";
import { TZ, makeEnv, makeUser } from "./helpers/fixtures";

async function setup() {
  const t = makeEnv();
  const u = await makeUser(t.db);
  const balances = async () =>
    Object.fromEntries((await listWallets(t.db, u.user.id)).map((w) => [w.name, w.balance])) as Record<string, number>;
  const count = async (table: string) => (await t.db.first<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n;
  /** A transaction as the bank notification would have saved it. */
  const notice = async (type: "income" | "expense", amount: number, title: string) =>
    (await createTransaction(t.db, u.user.id, { type, walletId: u.bank.id, amount, title }, { source: "notification" }))
      .tx;
  const tx = (id: string) =>
    t.db.first<{ type: string; amount: number; title: string }>(
      `SELECT type, amount, title FROM transactions WHERE id = ?`,
      id,
    );
  const month = async () => (await buildReport(t.db, u.user.id, periodRange("month", Date.now(), TZ), TZ)).summary;
  return { ...t, ...u, balances, count, notice, tx, month };
}

describe("sổ nợ", () => {
  it("ghi nợ không đổi số dư ví nào và không vào báo cáo thu chi", async () => {
    const t = await setup();
    const debt = await createDebt(t.db, t.ctx, TZ, { person: "Nam", direction: "lent", amount: 500_000 });
    expect(debt).toMatchObject({ person: "Nam", remaining: 500_000, status: "open" });
    await createDebt(t.db, t.ctx, TZ, { person: "Hậu", direction: "borrowed", amount: 1_600_000 });
    expect(await t.balances()).toEqual({ "Tiền mặt": 0, "Ngân hàng": 0 });
    expect(await t.count("transactions")).toBe(0);
    const r = await buildReport(t.db, t.user.id, periodRange("month", Date.now(), TZ), TZ);
    expect([r.summary.expense, r.summary.income]).toEqual([0, 0]);
  });

  it("trả dần rồi trả hết thì khoản nợ đóng lại; trả quá số còn lại bị từ chối", async () => {
    const t = await setup();
    const debt = await createDebt(t.db, t.ctx, TZ, { person: "Nam", direction: "lent", amount: 500_000 });
    const part = await payDebt(t.db, t.ctx, TZ, debt.id, { amount: 200_000 });
    expect(part.debt).toMatchObject({ paid: 200_000, remaining: 300_000, status: "open" });
    await expect(payDebt(t.db, t.ctx, TZ, debt.id, { amount: 400_000 })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    const rest = await payDebt(t.db, t.ctx, TZ, debt.id, {});
    expect(rest.debt).toMatchObject({ remaining: 0, status: "settled" });
    await expect(payDebt(t.db, t.ctx, TZ, debt.id, {})).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await listDebts(t.db, t.user.id, TZ)).toHaveLength(0);
    expect(await t.balances()).toEqual({ "Tiền mặt": 0, "Ngân hàng": 0 });
  });

  it("sổ nợ chỉ là ghi chú: giao dịch ngân hàng cùng số tiền giữ nguyên là thu/chi, ghi nợ, trả nợ hay xóa nợ đều không đụng tới", async () => {
    const t = await setup();
    const loan = await t.notice("income", 1_600_000, "Nhận tiền");
    const out = await t.notice("expense", 500_000, "Chuyển tiền");
    const debt = await createDebt(t.db, t.ctx, TZ, { person: "Hậu", direction: "borrowed", amount: 1_600_000 });
    await payDebt(t.db, t.ctx, TZ, debt.id, { amount: 500_000 });
    expect(await t.tx(loan.id)).toMatchObject({ type: "income", amount: 1_600_000, title: "Nhận tiền" });
    expect(await t.tx(out.id)).toMatchObject({ type: "expense", amount: 500_000, title: "Chuyển tiền" });
    expect(await t.count("debt_links")).toBe(0);
    const month = await t.month();
    expect([month.income, month.expense]).toEqual([1_600_000, 500_000]);
    await deleteDebt(t.db, t.ctx, debt.id);
    expect(await t.tx(loan.id)).toMatchObject({ type: "income" });
  });

  it("tìm khoản nợ theo tên không phân biệt dấu, chỉ đúng chiều", async () => {
    const t = await setup();
    await createDebt(t.db, t.ctx, TZ, { person: "Hùng", direction: "borrowed", amount: 100_000 });
    expect(await findOpenDebt(t.db, t.user.id, "hung", "borrowed")).not.toBeNull();
    expect(await findOpenDebt(t.db, t.user.id, "Hùng", "lent")).toBeNull();
  });
});

describe("nhắc nợ", () => {
  it("nhắc trước 3 ngày, 1 ngày, đúng hạn, rồi 3 ngày một lần khi quá hạn; không nhắc lại cùng ngày", async () => {
    const { runScheduled } = await import("../apps/worker/src/cron/scheduler");
    const { addDays, startOfLocalDay, toLocalDate } = await import("@finance/shared");
    const { vi } = await import("vitest");
    const t = await setup();
    const today = toLocalDate(Date.now(), TZ);
    await createDebt(t.db, t.ctx, TZ, {
      person: "Nam",
      direction: "lent",
      amount: 500_000,
      dueDate: addDays(today, 3),
    });
    await createDebt(t.db, t.ctx, TZ, {
      person: "Lan",
      direction: "lent",
      amount: 100_000,
      dueDate: addDays(today, 2),
    });
    const send = vi.fn(async (..._args: unknown[]) => {});
    const at = startOfLocalDay(today, TZ) + 9 * 3600_000;
    await runScheduled(t.env, at, send);
    await runScheduled(t.env, at + 3600_000, send);
    const msgs = send.mock.calls.map((c) => String(c[2])).filter((x) => x.includes("nợ bạn"));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("Nam nợ bạn 500.000");
    expect(msgs[0]).toContain("Còn 3 ngày");
    const buttons = send.mock.calls.find((c) => String(c[2]).includes("Nam"))![3] as Array<
      Array<{ callback_data: string }>
    >;
    expect(buttons[0]![0]!.callback_data).toMatch(/^dbp:/);
  });
});

describe("API sổ nợ", () => {
  it("tạo, trả một phần, trả hết, xóa; người khác không đụng được", async () => {
    const { client, BOB } = await import("./helpers/fixtures");
    const t = await setup();
    const call = await client(t.env, t.db, t.user.id);
    const json = async (r: Response) => ((await r.json()) as { data: Record<string, unknown> }).data;
    const created = await call("POST", "/api/v1/debts", { person: "Nam", direction: "lent", amount: 500_000 });
    expect(created.status).toBe(201);
    const debt = await json(created);
    expect(await json(await call("POST", `/api/v1/debts/${debt.id}/pay`, { amount: 200_000 }))).toMatchObject({
      remaining: 300_000,
    });
    const bob = await makeUser(t.db, BOB);
    const other = await client(t.env, t.db, bob.user.id);
    expect((await other("POST", `/api/v1/debts/${debt.id}/pay`, {})).status).toBe(404);
    expect((await other("DELETE", `/api/v1/debts/${debt.id}`)).status).toBe(404);
    expect(await json(await call("POST", `/api/v1/debts/${debt.id}/pay`, {}))).toMatchObject({ status: "settled" });
    expect((await call("DELETE", `/api/v1/debts/${debt.id}`)).status).toBe(200);
    expect((await t.balances())["Tiền mặt"]).toBe(0);
  });
});

describe("sao lưu có sổ nợ", () => {
  it("xuất rồi khôi phục giữ khoản nợ và lần trả; bản cũ không có sổ nợ vẫn khôi phục được", async () => {
    const { exportBackup, restoreBackup } = await import("../apps/worker/src/services/exports");
    const t = await setup();
    await t.notice("expense", 500_000, "Chuyển tiền");
    const debt = await createDebt(t.db, t.ctx, TZ, { person: "Nam", direction: "lent", amount: 500_000 });
    await payDebt(t.db, t.ctx, TZ, debt.id, { amount: 200_000 });
    const before = await t.balances();
    const file = JSON.parse(JSON.stringify(await exportBackup(t.db, t.user.id)));
    await restoreBackup(t.db, t.ctx, file);
    expect(await t.balances()).toEqual(before);
    const [d] = await listDebts(t.db, t.user.id, TZ);
    expect(d).toMatchObject({ person: "Nam", paid: 200_000, remaining: 300_000 });
    expect(await t.count("debt_links")).toBe(0);
    expect((await t.month()).expense).toBe(500_000);

    const old = JSON.parse(JSON.stringify(file));
    delete old.data.debts;
    delete old.data.debt_payments;
    delete old.data.debt_links;
    await restoreBackup(t.db, t.ctx, old);
    expect(await listDebts(t.db, t.user.id, TZ, true)).toHaveLength(0);
  });

  it("bản sao lưu kiểu cũ (nợ là chuyển tiền qua ví “Cho vay & nợ”) được khôi phục theo cách mới", async () => {
    const { exportBackup, restoreBackup } = await import("../apps/worker/src/services/exports");
    const { createWallet } = await import("../apps/worker/src/services/wallets");
    const t = await setup();
    const w = await createWallet(t.db, t.ctx, { name: "Cho vay & nợ", type: "other", allowNegative: true });
    const debt = await createDebt(t.db, t.ctx, TZ, { person: "Hậu", direction: "borrowed", amount: 1_600_000 });
    await createTransaction(
      t.db,
      t.user.id,
      { type: "transfer", walletId: w.id, toWalletId: t.bank.id, amount: 1_600_000, title: "Mượn Hậu" },
      { source: "bot", idempotencyKey: `debt:${debt.id}` },
    );
    const file = JSON.parse(JSON.stringify(await exportBackup(t.db, t.user.id)));
    await restoreBackup(t.db, t.ctx, file);
    expect(await t.balances()).toEqual({ "Tiền mặt": 0, "Ngân hàng": 0 });
    expect(await t.count("transactions")).toBe(0);
    expect(await listDebts(t.db, t.user.id, TZ)).toHaveLength(1);
  });
});

describe("chuyển sang sổ nợ riêng (migration 0006)", () => {
  it("bỏ các khoản chuyển tiền kiểu cũ, ví về số thật, ẩn ví nợ, giữ sổ nợ", async () => {
    const { createTestD1 } = await import("./helpers/d1");
    const { Db } = await import("../apps/worker/src/database/db");
    const { createWallet } = await import("../apps/worker/src/services/wallets");
    const d1 = createTestD1("0006");
    const db = new Db(d1);
    const u = await makeUser(db);
    await createTransaction(
      db,
      u.user.id,
      { type: "expense", walletId: u.bank.id, amount: 100_000, title: "Ăn trưa" },
      { source: "bot" },
    );
    const w = await createWallet(db, u.ctx, { name: "Cho vay & nợ", type: "other", allowNegative: true });
    await db.run(`UPDATE user_settings SET debt_wallet_id = ? WHERE user_id = ?`, w.id, u.user.id);
    await db.run(
      `INSERT INTO debts (id, user_id, person, person_key, direction, amount, created_at, updated_at)
       VALUES ('d1', ?, 'Hậu', 'hau', 'borrowed', 1600000, 1, 1)`,
      u.user.id,
    );
    await createTransaction(
      db,
      u.user.id,
      { type: "transfer", walletId: w.id, toWalletId: u.bank.id, amount: 1_600_000, title: "Mượn Hậu" },
      { source: "bot", idempotencyKey: "debt:d1" },
    );
    expect((await listWallets(db, u.user.id)).find((x) => x.id === u.bank.id)!.balance).toBe(1_500_000);

    d1.migrateRest();
    const wallets = await listWallets(db, u.user.id);
    expect(Object.fromEntries(wallets.map((x) => [x.name, x.balance]))).toEqual({
      "Tiền mặt": 0,
      "Ngân hàng": -100_000,
    });
    expect(await listDebts(db, u.user.id, TZ)).toHaveLength(1);
    expect((await db.first<{ n: number }>(`SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL`))!.n).toBe(
      1,
    );
  });
});
