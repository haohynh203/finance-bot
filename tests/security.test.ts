import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../apps/worker/src/index";
import { consumeLoginLink, createSession, resolveSession, verifyInitData } from "../apps/worker/src/services/auth";
import { createTransaction } from "../apps/worker/src/services/ledger";
import { createBudget } from "../apps/worker/src/services/budgets";
import { createGoal } from "../apps/worker/src/services/savings";
import { createSubscription } from "../apps/worker/src/services/subscriptions";
import { csvCell } from "../apps/worker/src/services/exports";
import { redactSensitive } from "../apps/worker/src/services/gemini";
import { sendTelegramMessage } from "../apps/worker/src/services/telegramApi";
import { ALICE, BOB, client, makeEnv, makeUser, TEST_SECRET, TZ } from "./helpers/fixtures";

const TOKEN = "123456:TEST-FAKE-TOKEN";
function signInitData(fields: Record<string, string>, token = TOKEN) {
  const check = Object.entries(fields)
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac("sha256", secret).update(check).digest("hex") }).toString();
}
const nowS = () => Math.floor(Date.now() / 1000);

describe("Telegram initData", () => {
  const fields = () => ({
    auth_date: String(nowS()),
    user: JSON.stringify({ id: ALICE, first_name: "A" }),
    query_id: "q1",
  });
  it("accepts a valid signature", async () =>
    expect((await verifyInitData(signInitData(fields()), TOKEN))?.user.id).toBe(ALICE));
  it("rejects tampering, wrong bot token, expiry and missing hash", async () => {
    const good = signInitData(fields());
    expect(await verifyInitData(good.replace(String(ALICE), String(BOB)), TOKEN)).toBeNull();
    expect(await verifyInitData(signInitData(fields(), "999:OTHER"), TOKEN)).toBeNull();
    expect(await verifyInitData(signInitData({ ...fields(), auth_date: String(nowS() - 90_000) }), TOKEN)).toBeNull();
    expect(await verifyInitData("user=%7B%7D&auth_date=1", TOKEN)).toBeNull();
  });
  it("login endpoint issues a session only for allowlisted users", async () => {
    const { env } = makeEnv({ TELEGRAM_ALLOWED_USER_IDS: String(ALICE) });
    const post = (id: number) =>
      app.fetch(
        new Request("https://finance.example.test/api/v1/auth/telegram", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ initData: signInitData({ auth_date: String(nowS()), user: JSON.stringify({ id }) }) }),
        }),
        env,
      );
    const okRes = await post(ALICE);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("set-cookie")).toMatch(/HttpOnly/);
    expect((await post(BOB)).status).toBe(403);
  });
});

describe("sessions", () => {
  it("expire, can be revoked, and login links are single-use", async () => {
    const { db, env } = makeEnv();
    const a = await makeUser(db);
    const { token } = await createSession(db, TEST_SECRET, a.user.id, "web");
    expect(await resolveSession(db, TEST_SECRET, token)).toMatchObject({ userId: a.user.id });
    await db.run("UPDATE auth_sessions SET expires_at = 1");
    expect(await resolveSession(db, TEST_SECRET, token)).toBe("expired");
    const link = await createSession(db, TEST_SECRET, a.user.id, "web", "login_link");
    expect(await resolveSession(db, TEST_SECRET, link.token)).toBeNull();
    expect(await consumeLoginLink(db, TEST_SECRET, link.token)).toBe(a.user.id);
    expect(await consumeLoginLink(db, TEST_SECRET, link.token)).toBeNull();
    const call = await client(env, db, a.user.id);
    expect((await call("GET", "/api/v1/wallets")).status).toBe(200);
    expect((await call("POST", "/api/v1/auth/logout")).status).toBe(200);
    expect((await call("GET", "/api/v1/wallets")).status).toBe(401);
  });
  it("revokes access when removed from the allowlist", async () => {
    const { db, env } = makeEnv();
    const a = await makeUser(db);
    const call = await client(env, db, a.user.id);
    env.TELEGRAM_ALLOWED_USER_IDS = String(BOB);
    expect((await call("GET", "/api/v1/wallets")).status).toBe(403);
  });
});

describe("user isolation (IDOR)", () => {
  let t: ReturnType<typeof makeEnv>;
  beforeEach(() => {
    t = makeEnv();
  });

  it("Bob cannot read or modify any of Alice's resources", async () => {
    const a = await makeUser(t.db, ALICE);
    const b = await makeUser(t.db, BOB);
    const { tx } = await createTransaction(
      t.db,
      a.user.id,
      { type: "expense", walletId: a.cash.id, amount: 5000, title: "secret" },
      { source: "test" },
    );
    const budget = await createBudget(t.db, a.ctx, TZ, { name: "B", amount: 1000 });
    const goal = await createGoal(t.db, a.ctx, TZ, { name: "G", targetAmount: 1000 });
    const sub = await createSubscription(t.db, a.ctx, TZ, {
      name: "S",
      amount: 1000,
      cycle: "monthly",
      nextDueDate: "2026-12-01",
      walletId: a.cash.id,
    });
    const bob = await client(t.env, t.db, b.user.id);
    const attempts: Array<[string, string, unknown?]> = [
      ["GET", `/api/v1/transactions/${tx.id}`],
      ["GET", `/api/v1/transactions/${tx.id}/history`],
      ["PATCH", `/api/v1/transactions/${tx.id}`, { amount: 1 }],
      ["DELETE", `/api/v1/transactions/${tx.id}`],
      ["POST", `/api/v1/transactions/${tx.id}/restore`, {}],
      ["POST", `/api/v1/transactions/${tx.id}/duplicate`, {}],
      ["GET", `/api/v1/wallets/${a.cash.id}`],
      ["PATCH", `/api/v1/wallets/${a.cash.id}`, { name: "x" }],
      ["POST", `/api/v1/wallets/${a.cash.id}/reconcile`, { actualBalance: 0 }],
      ["PATCH", `/api/v1/categories/${a.cat("food")}`, { name: "x" }],
      ["PATCH", `/api/v1/budgets/${budget.id}`, { amount: 1 }],
      ["DELETE", `/api/v1/budgets/${budget.id}`],
      ["PATCH", `/api/v1/savings/${goal.id}`, { name: "x" }],
      ["DELETE", `/api/v1/savings/${goal.id}`],
      ["POST", `/api/v1/savings/${goal.id}/contributions`, { amount: 1, direction: "deposit" }],
      ["PATCH", `/api/v1/subscriptions/${sub.id}`, { name: "x" }],
      ["GET", `/api/v1/subscriptions/${sub.id}/payments`],
      ["POST", `/api/v1/subscriptions/${sub.id}/pay`, { dueDate: "2026-12-01" }],
      ["POST", `/api/v1/subscriptions/${sub.id}/skip`, { dueDate: "2026-12-01" }],
    ];
    for (const [m, p, body] of attempts)
      expect(`${m} ${p} → ${(await bob(m, p, body)).status}`).toBe(`${m} ${p} → 404`);
    // Using Alice's wallet / category as a reference in Bob's own data is rejected
    expect(
      (await bob("POST", "/api/v1/transactions", { type: "expense", walletId: a.cash.id, amount: 1 })).status,
    ).toBe(400);
    expect(
      (
        await bob("POST", "/api/v1/transactions", {
          type: "transfer",
          walletId: b.cash.id,
          toWalletId: a.cash.id,
          amount: 1,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await bob("POST", "/api/v1/transactions", {
          type: "expense",
          walletId: b.cash.id,
          amount: 1,
          categoryId: a.cat("food"),
        })
      ).status,
    ).toBe(400);
    const list = (await (await bob("GET", `/api/v1/transactions?walletId=${a.cash.id}`)).json()) as {
      data: { total: number };
    };
    expect(list.data.total).toBe(0);
    expect((await t.db.first<{ b: number }>("SELECT balance AS b FROM wallets WHERE id = ?", a.cash.id))!.b).toBe(
      -5000,
    );
  });

  it("ignores a client-supplied user_id", async () => {
    const a = await makeUser(t.db, ALICE);
    const b = await makeUser(t.db, BOB);
    const bob = await client(t.env, t.db, b.user.id);
    const res = await bob("POST", "/api/v1/wallets", { name: "Mine", userId: a.user.id, user_id: a.user.id });
    expect(res.status).toBe(201);
    expect((await t.db.first<{ u: string }>("SELECT user_id AS u FROM wallets WHERE name = 'Mine'"))!.u).toBe(
      b.user.id,
    );
  });
});

describe("HTTP hardening", () => {
  it("requires auth, sets security headers and hides internals", async () => {
    const t = makeEnv();
    const res = await app.fetch(new Request("https://finance.example.test/api/v1/wallets"), t.env);
    expect(res.status).toBe(401);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    const a = await makeUser(t.db);
    const call = await client(t.env, t.db, a.user.id);
    t.d1.failOn = /FROM wallets/;
    const broken = await call("GET", "/api/v1/wallets");
    expect(broken.status).toBe(503);
    expect(await broken.text()).not.toMatch(/simulated|D1_ERROR|stack/);
  });
  it("rejects cross-origin writes and replays Idempotency-Key requests", async () => {
    const t = makeEnv();
    const a = await makeUser(t.db);
    const call = await client(t.env, t.db, a.user.id);
    const body = { type: "expense", walletId: a.cash.id, amount: 1000 };
    expect((await call("POST", "/api/v1/transactions", body, { origin: "https://evil.example" })).status).toBe(403);
    const h = { "idempotency-key": "abcdefgh-1234" };
    const r1 = await call("POST", "/api/v1/transactions", body, h);
    const r2 = await call("POST", "/api/v1/transactions", body, h);
    expect([r1.status, r2.status, r2.headers.get("idempotent-replay")]).toEqual([201, 201, "true"]);
    expect((await call("POST", "/api/v1/transactions", { ...body, amount: 2000 }, h)).status).toBe(422);
    expect((await t.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM transactions"))!.n).toBe(1);
  });
  it("escapes CSV formulas and redacts sensitive text before AI", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell(-5000)).toBe("-5000");
    const out = redactSensitive("chuyển 500000 tới stk 0123 4567 8901 mail a@b.com otp 123456");
    expect(out).toContain("500000");
    expect(out).not.toMatch(/0123|a@b\.com|123456/);
  });
});

describe("notification formatting", () => {
  it("sends escaped HTML with a bold title", async () => {
    const bodies: Array<{ text: string; parse_mode: string }> = [];
    const fetchFn = (async (_u: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return new Response("{}");
    }) as never;
    await sendTelegramMessage(
      { TELEGRAM_BOT_TOKEN: TOKEN } as never,
      1,
      "⏰ <script> đến hạn\n\nA & B",
      undefined,
      fetchFn,
    );
    expect(bodies[0]).toMatchObject({ parse_mode: "HTML", text: "<b>⏰ &lt;script&gt; đến hạn</b>\n\nA &amp; B" });
  });
});
