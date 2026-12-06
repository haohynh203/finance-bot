import { Db } from "../../apps/worker/src/database/db";
import type { Env } from "../../apps/worker/src/env";
import app from "../../apps/worker/src/index";
import { createSession } from "../../apps/worker/src/services/auth";
import { listCategories } from "../../apps/worker/src/services/categories";
import { ensureUser } from "../../apps/worker/src/services/users";
import { createWallet, listWallets } from "../../apps/worker/src/services/wallets";
import { createTestD1 } from "./d1";

// All values below are fake test data — never real secrets.
export const TEST_SECRET = "test-session-secret-0123456789-abcdefghij";
export const ALICE = 1001;
export const BOB = 1002;
export const TZ = "Asia/Ho_Chi_Minh";

export function makeEnv(extra: Partial<Env> = {}) {
  const d1 = createTestD1();
  const env: Env = {
    DB: d1,
    APP_ENV: "test",
    APP_URL: "https://finance.example.test",
    APP_TIMEZONE: TZ,
    SESSION_SECRET: TEST_SECRET,
    TELEGRAM_BOT_TOKEN: "123456:TEST-FAKE-TOKEN",
    TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
    TELEGRAM_ALLOWED_USER_IDS: `${ALICE},${BOB}`,
    LOG_LEVEL: "error",
    ...extra,
  };
  return { env, d1, db: new Db(d1) };
}

export async function makeUser(db: Db, telegramId = ALICE) {
  const user = await ensureUser(db, { id: telegramId, first_name: `U${telegramId}` }, TZ);
  const cash = (await listWallets(db, user.id))[0]!;
  const bank = await createWallet(db, { userId: user.id, source: "test" }, { name: "Ngân hàng", type: "bank" });
  const cats = await listCategories(db, user.id);
  const cat = (key: string) => cats.find((c) => c.key === key)!.id;
  return { user, cash, bank, cat, ctx: { userId: user.id, source: "test" } };
}

export async function client(env: Env, db: Db, userId: string) {
  const { token } = await createSession(db, TEST_SECRET, userId, "test");
  return (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request(`https://finance.example.test${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
    );
}
