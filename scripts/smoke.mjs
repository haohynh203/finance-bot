// End-to-end smoke test against a running LOCAL `wrangler dev` (real workerd + local D1).
// Usage: SMOKE_BOT_TOKEN=<fake local token> node scripts/smoke.mjs [baseUrl] [telegramId]
import { createHmac, randomUUID } from "node:crypto";

const base = process.argv[2] ?? "http://localhost:8787";
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(base))
  throw new Error("smoke test only runs against localhost (it writes data)");
const token = process.env.SMOKE_BOT_TOKEN;
if (!token) throw new Error("set SMOKE_BOT_TOKEN to the TELEGRAM_BOT_TOKEN used by wrangler dev");
const fields = {
  auth_date: String(Math.floor(Date.now() / 1000)),
  user: JSON.stringify({ id: Number(process.argv[3] ?? 1001), first_name: "Smoke" }),
};
const secret = createHmac("sha256", "WebAppData").update(token).digest();
const hash = createHmac("sha256", secret)
  .update(
    Object.entries(fields)
      .map(([k, v]) => `${k}=${v}`)
      .sort()
      .join("\n"),
  )
  .digest("hex");
const initData = new URLSearchParams({ ...fields, hash }).toString();

let bearer = "";
let failures = 0;
async function call(method, path, body, headers = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(bearer && { authorization: `Bearer ${bearer}` }),
      ...(body !== undefined && { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, data: json?.data, json, text, headers: res.headers };
}
function check(name, ok, extra = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : " " + extra}`);
}
async function expect(name, status, method, path, body, headers) {
  const r = await call(method, path, body, headers);
  check(name, r.status === status, `→ ${r.status} ${r.text.slice(0, 200)}`);
  return r;
}

await expect("health", 200, "GET", "/api/v1/health");
await expect("unauthenticated is 401", 401, "GET", "/api/v1/wallets");
await expect("webhook without secret is 401", 401, "POST", "/telegram/webhook", { update_id: 1 });
const page = await call("GET", "/transactions");
check(
  "SPA served with CSP",
  page.status === 200 && page.text.includes('id="root"') && !!page.headers.get("content-security-policy"),
);
bearer = (await expect("initData login", 200, "POST", "/api/v1/auth/telegram", { initData })).data?.token ?? "";

const cats = (await expect("categories", 200, "GET", "/api/v1/categories")).data;
const cash = (await call("GET", "/api/v1/wallets")).data.find((w) => w.isDefault);
const strict = (
  await expect("create non-negative wallet", 201, "POST", "/api/v1/wallets", {
    name: `Smoke ${randomUUID().slice(0, 8)}`,
    initialBalance: 10000,
    allowNegative: false,
  })
).data;
const balance = async (id) => (await call("GET", `/api/v1/wallets/${id}`)).data.balance;
const before = await balance(cash.id);

const key = { "idempotency-key": randomUUID() };
const body = {
  type: "expense",
  walletId: strict.id,
  amount: 4000,
  categoryId: cats.find((c) => c.key === "food").id,
  title: "Cà phê",
  tags: ["a", "b"],
};
const tx = (await expect("create expense", 201, "POST", "/api/v1/transactions", body, key)).data;
await expect("idempotent replay", 201, "POST", "/api/v1/transactions", body, key);
check("recorded once, tags kept", (await balance(strict.id)) === 6000 && tx?.tags?.length === 2);
await expect("overdraft blocked by D1 trigger", 422, "POST", "/api/v1/transactions", { ...body, amount: 6001 });
check("failed batch rolled back", (await balance(strict.id)) === 6000);
check("no orphan transaction", (await call("GET", `/api/v1/transactions?walletId=${strict.id}`)).data.total === 1);
await expect("edit", 200, "PATCH", `/api/v1/transactions/${tx.id}`, { amount: 10000 });
check("edit balance", (await balance(strict.id)) === 0);
await expect("transfer", 201, "POST", "/api/v1/transactions", {
  type: "transfer",
  walletId: cash.id,
  toWalletId: strict.id,
  amount: 5000,
});
check("transfer balances", (await balance(strict.id)) === 5000 && (await balance(cash.id)) === before - 5000);
await expect("delete", 200, "DELETE", `/api/v1/transactions/${tx.id}`);
await expect("restore", 200, "POST", `/api/v1/transactions/${tx.id}/restore`, {});
check("balance after delete+restore", (await balance(strict.id)) === 5000);
await expect("history", 200, "GET", `/api/v1/transactions/${tx.id}/history`);
await expect("search", 200, "GET", "/api/v1/transactions?q=C%C3%A0&sort=amount");

const parsed = (await expect("parse text", 200, "POST", "/api/v1/transactions/parse", { text: "cà phê 25k" })).data;
await expect("confirm parsed", 200, "POST", `/api/v1/transactions/pending/${parsed.pendingId}/confirm`, {});

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date());
const budget = (await expect("budget", 201, "POST", "/api/v1/budgets", { name: "Smoke", amount: 100000 })).data;
const goal = (await expect("saving goal", 201, "POST", "/api/v1/savings", { name: "Smoke", targetAmount: 100000 }))
  .data;
await expect("contribute", 201, "POST", `/api/v1/savings/${goal.id}/contributions`, {
  amount: 1000,
  direction: "deposit",
});
await expect("over-withdraw blocked", 422, "POST", `/api/v1/savings/${goal.id}/contributions`, {
  amount: 5000,
  direction: "withdraw",
});
const sub = (
  await expect("subscription", 201, "POST", "/api/v1/subscriptions", {
    name: "Smoke",
    amount: 1000,
    cycle: "monthly",
    nextDueDate: today,
    walletId: cash.id,
  })
).data;
await expect("pay period", 200, "POST", `/api/v1/subscriptions/${sub.id}/pay`, { dueDate: today });
await expect("double pay blocked", 409, "POST", `/api/v1/subscriptions/${sub.id}/pay`, { dueDate: today });
await expect("budget series", 200, "GET", `/api/v1/budgets/${budget.id}/series`);
for (const p of [
  "dashboard?period=month",
  "dashboard?period=year",
  "reports?period=week",
  `calendar?from=${today}&to=${today}`,
  "budgets",
  "savings",
  "subscriptions",
  "notifications",
  "settings",
  "settings/ai-usage",
]) {
  await expect(p, 200, "GET", `/api/v1/${p}`);
}
await expect("csv export", 200, "GET", "/api/v1/export/transactions.csv");
const backup = (await expect("backup export", 200, "GET", "/api/v1/export/backup.json")).json;
const total = (await call("GET", "/api/v1/dashboard")).data.totals;
await expect("restore backup", 200, "POST", "/api/v1/export/restore", backup);
check(
  "totals identical after restore",
  JSON.stringify((await call("GET", "/api/v1/dashboard")).data.totals) === JSON.stringify(total),
);
await expect("old ids are gone after restore", 404, "PATCH", `/api/v1/budgets/${budget.id}`, { amount: 5 });
await expect("logout", 200, "POST", "/api/v1/auth/logout", {});
await expect("session revoked", 401, "GET", "/api/v1/wallets");

console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll smoke checks passed");
process.exit(failures ? 1 : 0);
