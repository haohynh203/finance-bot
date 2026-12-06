import { describe, expect, it, vi } from "vitest";
import { startOfLocalDay, toLocalDate } from "@finance/shared";
import { runScheduled } from "../apps/worker/src/cron/scheduler";
import { createBudget } from "../apps/worker/src/services/budgets";
import { afterSaveHint } from "../apps/worker/src/services/hints";
import { createTransaction } from "../apps/worker/src/services/ledger";
import { updateSettings } from "../apps/worker/src/services/settings";
import { TZ, makeEnv, makeUser } from "./helpers/fixtures";

const today = () => toLocalDate(Date.now(), TZ);
const at = (hour: number) => startOfLocalDay(today(), TZ) + hour * 3600_000;

async function setup() {
  const t = makeEnv();
  const a = await makeUser(t.db);
  const spend = (amount: number, occurredAt = Date.now(), categoryId: string | null = null) =>
    createTransaction(
      t.db,
      a.user.id,
      { type: "expense", walletId: a.cash.id, amount, categoryId, occurredAt },
      { source: "test" },
    );
  return { ...t, ...a, spend };
}
const evening = (send: ReturnType<typeof vi.fn>) =>
  send.mock.calls.filter((c) => String(c[2]).includes("chưa ghi khoản nào"));

describe("nhắc buổi tối", () => {
  it("nhắc một lần sau 21h nếu hôm nay chưa ghi gì và gần đây có dùng sổ", async () => {
    const t = await setup();
    await t.spend(30_000, at(10) - 86_400_000); // yesterday
    const send = vi.fn(async () => {});
    await runScheduled(t.env, at(20), send);
    expect(evening(send)).toHaveLength(0);
    await runScheduled(t.env, at(21), send);
    await runScheduled(t.env, at(22), send);
    expect(evening(send)).toHaveLength(1);
  });

  it("không nhắc khi hôm nay đã có giao dịch, khi lâu không dùng sổ, hoặc khi đã tắt", async () => {
    const t = await setup();
    const send = vi.fn(async () => {});
    await runScheduled(t.env, at(21), send); // never used the book: stay quiet
    expect(evening(send)).toHaveLength(0);
    await t.spend(30_000, at(9));
    await runScheduled(t.env, at(21), send);
    expect(evening(send)).toHaveLength(0);

    const t2 = await setup();
    await t2.spend(30_000, at(10) - 86_400_000);
    await updateSettings(t2.db, t2.ctx, { eveningReminder: false });
    const send2 = vi.fn(async () => {});
    await runScheduled(t2.env, at(21), send2);
    expect(evening(send2)).toHaveLength(0);
  });
});

describe("dòng tóm tắt sau khi ghi", () => {
  it("không nói gì với khoản chi đầu tiên trong ngày và chưa có ngân sách", async () => {
    const t = await setup();
    const { tx } = await t.spend(25_000);
    expect(await afterSaveHint(t.db, t.user.id, TZ, tx)).toBe("");
  });

  it("báo tổng chi hôm nay từ khoản thứ hai, và ngân sách khi đã dùng từ 70%", async () => {
    const t = await setup();
    await createBudget(t.db, t.ctx, TZ, { name: "Tổng", amount: 100_000 });
    await t.spend(30_000);
    const { tx: second } = await t.spend(45_000);
    const hint = await afterSaveHint(t.db, t.user.id, TZ, second);
    expect(hint).toContain("Hôm nay đã chi 75.000");
    expect(hint).toContain("Ngân sách Tổng: 75%");
    const { tx: third } = await t.spend(40_000);
    expect(await afterSaveHint(t.db, t.user.id, TZ, third)).toContain("vượt 15.000");
  });

  it("khoản thu không có dòng tóm tắt", async () => {
    const t = await setup();
    const { tx } = await createTransaction(
      t.db,
      t.user.id,
      { type: "income", walletId: t.cash.id, amount: 1000 },
      { source: "test" },
    );
    expect(await afterSaveHint(t.db, t.user.id, TZ, tx)).toBe("");
  });
});

describe("báo lỗi cho chủ bot", () => {
  it("việc chạy hằng giờ lỗi thì nhắn một lần mỗi giờ, không lộ chi tiết", async () => {
    const t = await setup();
    await t.db.run("DROP TABLE saving_goals"); // any failure inside the hourly run
    const send = vi.fn(async (..._a: unknown[]) => {});
    await runScheduled(t.env, at(9), send);
    await runScheduled(t.env, at(9) + 60_000, send);
    const alerts = send.mock.calls.map((c) => String(c[2])).filter((x) => x.includes("Bot vừa gặp lỗi"));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("chạy nhắc nhở");
    expect(alerts[0]).not.toMatch(/saving_goals|SQL|no such table/i);
  });

  it("yêu cầu từ web bị lỗi 500 cũng được báo", async () => {
    const { client } = await import("./helpers/fixtures");
    const t = await setup();
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: { body?: string }) => {
        sent.push(JSON.parse(init!.body!).text);
        return new Response(JSON.stringify({ ok: true, result: {} }));
      }),
    );
    const call = await client(t.env, t.db, t.user.id);
    await t.db.run("DROP TABLE budgets");
    expect((await call("GET", "/api/v1/budgets")).status).toBe(500);
    await new Promise((r) => setTimeout(r, 20));
    vi.unstubAllGlobals();
    expect(sent.some((x) => x.includes("Bot vừa gặp lỗi"))).toBe(true);
  });
});
