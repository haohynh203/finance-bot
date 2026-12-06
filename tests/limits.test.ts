import { describe, expect, it } from "vitest";
import { parseTransactionText } from "../packages/shared/src";
import { runScheduled } from "../apps/worker/src/cron/scheduler";
import { createBudget, listBudgets } from "../apps/worker/src/services/budgets";
import { cancelPending, confirmPending, intake } from "../apps/worker/src/services/intake";
import { deleteTransactions, ledgerBalance, listTransactions } from "../apps/worker/src/services/ledger";
import { createSubscription } from "../apps/worker/src/services/subscriptions";
import { createWallet, getWallet, updateWallet } from "../apps/worker/src/services/wallets";
import { createLogger } from "../apps/worker/src/utils/logger";
import { TZ, makeEnv, makeUser } from "./helpers/fixtures";
import { countQueries } from "./helpers/queries";

const log = createLogger("error");
const all = { page: 1, pageSize: 50, sort: "occurred_at", order: "desc" } as const;
const many = (n: number) => Array.from({ length: n }, (_, i) => `món${i} ${i + 10}k`).join(", ");

async function setup() {
  const t = makeEnv();
  const u = await makeUser(t.db);
  const propose = (text: string) => intake(t.db, t.env, log, u.user, text, "bot");
  return { ...t, ...u, propose };
}

describe("lưu nhiều giao dịch cùng lúc", () => {
  it("lưu 10 khoản chỉ tốn vài truy vấn", async () => {
    const t = await setup();
    const { pendingId } = await t.propose(many(10));
    const queries = countQueries(t.d1);
    expect(await confirmPending(t.db, t.user.id, pendingId!)).toHaveLength(10);
    expect(queries.n).toBeLessThanOrEqual(8);
    const balance = await ledgerBalance(t.db, t.user.id, t.cash.id);
    expect(balance!.stored).toBe(balance!.computed);
  });

  it("một khoản lỗi thì không khoản nào được lưu", async () => {
    const t = await setup();
    await updateWallet(t.db, t.ctx, t.cash.id, { allowNegative: false });
    const { pendingId } = await t.propose("lương 100k, ăn 500k");
    await expect(confirmPending(t.db, t.user.id, pendingId!)).rejects.toMatchObject({ code: "INSUFFICIENT_BALANCE" });
    await cancelPending(t.db, t.user.id, pendingId!);
    expect((await listTransactions(t.db, t.user.id, all)).total).toBe(0);
    expect((await getWallet(t.db, t.user.id, t.cash.id)).balance).toBe(0);
  });

  it("bấm Lưu hai lần cùng lúc không ghi trùng", async () => {
    const t = await setup();
    const { pendingId } = await t.propose(many(3));
    await Promise.allSettled([1, 2].map(() => confirmPending(t.db, t.user.id, pendingId!)));
    expect((await listTransactions(t.db, t.user.id, all)).total).toBe(3);
  });

  it("không lưu vào ví vừa bị lưu trữ", async () => {
    const t = await setup();
    const { pendingId } = await t.propose("ăn 30k bằng ngân hàng");
    await updateWallet(t.db, t.ctx, t.bank.id, { archived: true });
    await expect(confirmPending(t.db, t.user.id, pendingId!)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("hoàn tác cả nhóm trong một lần, kể cả khi ví không được âm", async () => {
    const t = await setup();
    const wallet = await createWallet(t.db, t.ctx, { name: "Hộp", type: "other", allowNegative: false });
    // income first, then spending it: undoing in this order would dip below zero in between
    const { pendingId } = await t.propose("lương 500k qua hộp, ăn 400k qua hộp");
    const saved = await confirmPending(t.db, t.user.id, pendingId!);
    const queries = countQueries(t.d1);
    expect(
      await deleteTransactions(
        t.db,
        t.user.id,
        saved.map((s) => s.id),
        t.ctx,
      ),
    ).toBe(2);
    expect(queries.n).toBeLessThanOrEqual(3);
    expect((await getWallet(t.db, t.user.id, wallet.id)).balance).toBe(0);
    expect(
      await deleteTransactions(
        t.db,
        t.user.id,
        saved.map((s) => s.id),
        t.ctx,
      ),
    ).toBe(0);
  });

  it("báo cho người dùng khi vượt quá 10 khoản một tin", async () => {
    const t = await setup();
    const r = await t.propose(many(12));
    expect(r.proposals).toHaveLength(10);
    expect(r.problems.join(" ")).toContain("10");
  });
});

describe("giới hạn truy vấn D1", () => {
  it("số truy vấn không tăng theo số ngân sách", async () => {
    const t = await setup();
    for (let i = 0; i < 10; i++) await createBudget(t.db, t.ctx, TZ, { name: `b${i}`, amount: 1000 });
    const queries = countQueries(t.d1);
    expect(await listBudgets(t.db, t.user.id, TZ)).toHaveLength(10);
    expect(queries.n).toBeLessThanOrEqual(2);
  });

  it("cron chạy lại không tốn truy vấn cho thông báo đã gửi", async () => {
    const t = await setup();
    await t.db.run("UPDATE user_settings SET daily_report = 1, weekly_report = 1, monthly_report = 1");
    const now = Date.parse("2027-02-28T21:00:00+07:00");
    for (let i = 0; i < 10; i++) {
      await createBudget(t.db, t.ctx, TZ, { name: `b${i}`, amount: 1000 });
      await createSubscription(t.db, t.ctx, TZ, {
        name: `s${i}`,
        amount: 1000,
        cycle: "monthly",
        nextDueDate: "2027-03-07",
      });
    }
    const sent: string[] = [];
    const send = async (_e: unknown, _c: number, text: string) => void sent.push(text);
    await runScheduled(t.env, now, send);
    const first = sent.length;
    const queries = countQueries(t.d1);
    await runScheduled(t.env, now + 3600_000, send);
    expect(sent).toHaveLength(first);
    expect(queries.n).toBeLessThanOrEqual(20);
  });
});

describe("ngày trong câu", () => {
  const dates = (s: string, today = "2027-01-02") => parseTransactionText(s, today).items.map((i) => i.date);

  it("mỗi khoản giữ ngày riêng", () => {
    expect(dates("hôm qua ăn 50k, hôm nay cà phê 20k")).toEqual(["2027-01-01", "2027-01-02"]);
    expect(dates("ăn 10k, hôm qua cà phê 20k, trà 5k, hôm nay xăng 50k")).toEqual([
      "2027-01-02",
      "2027-01-01",
      "2027-01-01",
      "2027-01-02",
    ]);
  });
  it("một mốc ngày duy nhất áp dụng cho cả câu", () => {
    expect(dates("hôm qua ăn 50k và cà phê 20k")).toEqual(["2027-01-01", "2027-01-01"]);
    expect(dates("ăn 50k và cà phê 20k hôm qua")).toEqual(["2027-01-01", "2027-01-01"]);
  });
  it("ngày không ghi năm mà nằm ở tương lai xa là của năm trước", () => {
    expect(dates("ăn 30k ngày 28/12")).toEqual(["2026-12-28"]);
    expect(dates("ăn 30k ngày 5/1")).toEqual(["2027-01-05"]);
    expect(dates("ăn 30k ngày 28/12/2027")).toEqual(["2027-12-28"]);
  });
  it("phân số đi với đơn vị không phải ngày", () => {
    expect(parseTransactionText("1/2 kg thịt 80k", "2027-03-09").items[0]).toMatchObject({
      title: "1/2 kg thịt",
      date: "2027-03-09",
    });
  });
});
