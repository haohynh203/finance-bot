import { describe, expect, it } from "vitest";
import { aiParseTransactions } from "../apps/worker/src/services/gemini";
import { createLogger } from "../apps/worker/src/utils/logger";
import { makeEnv, makeUser } from "./helpers/fixtures";

/**
 * Calls the REAL Gemini API with made-up sentences. Skipped unless GEMINI_LIVE_KEY is set:
 *   npm run check:gemini
 */
const key = process.env.GEMINI_LIVE_KEY;
const model = process.env.GEMINI_LIVE_MODEL ?? "gemini-3.5-flash-lite";

describe.skipIf(!key)("Gemini live check", () => {
  it.each([
    ["mua áo hai trăm nghìn", [{ kind: "expense", amount: 200_000 }]],
    ["đi ăn hết 300k chia 3", [{ kind: "expense", amount: 100_000 }]],
    ["tối qua ăn lẩu ba trăm rưỡi nghìn", [{ kind: "expense", amount: 350_000, date: "2026-11-25" }]],
  ])(
    "%s",
    async (text, expected) => {
      const t = makeEnv({ AI_ENABLED: "true", GEMINI_API_KEY: key, GEMINI_MODEL: model, LOG_LEVEL: "warn" });
      const a = await makeUser(t.db);
      const result = await aiParseTransactions(t.db, t.env, createLogger("warn"), a.user.id, text, "2026-11-26", [
        "food",
        "shopping",
        "other_expense",
      ]);
      expect(result).toMatchObject({ ok: true, items: expected });
    },
    60_000,
  );
});
