import { describe, expect, it } from "vitest";
import { createTransaction, deleteTransaction } from "../apps/worker/src/services/ledger";
import { createWallet, deleteWallet, listWallets } from "../apps/worker/src/services/wallets";
import { makeEnv, makeUser } from "./helpers/fixtures";

async function setup() {
  const t = makeEnv();
  const u = await makeUser(t.db);
  return { ...t, ...u };
}

describe("xóa ví", () => {
  it("ví trống xóa được và biến mất khỏi danh sách", async () => {
    const t = await setup();
    const w = await createWallet(t.db, t.ctx, { name: "Ví thử", type: "cash" });
    await deleteWallet(t.db, t.ctx, w.id);
    expect((await listWallets(t.db, t.user.id, true)).some((x) => x.id === w.id)).toBe(false);
  });

  it("ví còn giao dịch thì không xóa; xóa hết giao dịch rồi thì xóa được", async () => {
    const t = await setup();
    const w = await createWallet(t.db, t.ctx, { name: "Ví thử", type: "cash", allowNegative: true });
    const { tx } = await createTransaction(
      t.db,
      t.user.id,
      { type: "expense", walletId: w.id, amount: 10_000, title: "Cà phê" },
      { source: "bot" },
    );
    await expect(deleteWallet(t.db, t.ctx, w.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await deleteTransaction(t.db, t.user.id, tx.id, t.ctx);
    await deleteWallet(t.db, t.ctx, w.id);
    expect((await listWallets(t.db, t.user.id, true)).some((x) => x.id === w.id)).toBe(false);
  });

  it("không xóa ví mặc định, không xóa ví của người khác", async () => {
    const t = await setup();
    await expect(deleteWallet(t.db, t.ctx, t.cash.id)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const other = await createWallet(t.db, t.ctx, { name: "Ví thử", type: "cash" });
    const { BOB } = await import("./helpers/fixtures");
    const bob = await makeUser(t.db, BOB);
    await expect(deleteWallet(t.db, bob.ctx, other.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
