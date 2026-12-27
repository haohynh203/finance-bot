import { describe, expect, it } from "vitest";
import app from "../apps/worker/src/index";
import { createWallet } from "../apps/worker/src/services/wallets";
import { createPending, intake, type Proposal } from "../apps/worker/src/services/intake";
import { handleTelegramWebhook } from "../apps/worker/src/bot/webhook";
import { createLogger } from "../apps/worker/src/utils/logger";
import { ALICE, BOB, makeEnv } from "./helpers/fixtures";

const botInfo = { id: 1, is_bot: true, first_name: "Test", username: "test_bot" } as never;

function harness(extra = {}) {
  const t = makeEnv(extra);
  const calls: Array<{ method: string; body: Record<string, any> }> = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Tests can answer other hosts (file download, Gemini) before the generic Telegram reply. */
  let route: ((url: string, init?: { body?: unknown }) => Response | undefined) | null = null;
  const fetchFn = (async (url: string, init?: { body?: unknown }) => {
    const routed = route?.(String(url), init);
    if (routed) return routed;
    const method = String(url).split("/").pop()!;
    calls.push({ method, body: typeof init?.body === "string" ? JSON.parse(init.body) : {} });
    return new Response(
      JSON.stringify({ ok: true, result: { message_id: 1, date: 0, chat: { id: 1, type: "private" } } }),
      { headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  let n = 1;
  const send = (update: object, secret = "test-webhook-secret") =>
    handleTelegramWebhook(
      new Request("https://x.test/telegram/webhook", {
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": secret },
        body: JSON.stringify(update),
      }),
      t.env,
      "req",
      { fetchFn, botInfo },
    );
  const from = (id: number) => ({ id, is_bot: false, first_name: "A" });
  const message = (text: string, id = ALICE, type = "private", updateId = n++, chat = id) => ({
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 0,
      chat: { id: chat, type },
      from: from(id),
      text,
      entities: text.startsWith("/") ? [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }] : [],
    },
  });
  const callback = (data: string, id = ALICE, updateId = n++) => ({
    update_id: updateId,
    callback_query: {
      id: String(updateId),
      chat_instance: "1",
      data,
      from: from(id),
      message: { message_id: 5, date: 1, chat: { id, type: "private" }, text: "x" },
    },
  });
  const sent = () => calls.filter((c) => c.body.text).map((c) => c.body.text as string);
  const button = (prefix: string): string => {
    for (const c of [...calls].reverse()) {
      const found = (c.body.reply_markup?.inline_keyboard ?? [])
        .flat()
        .find((b: { callback_data?: string }) => b.callback_data?.startsWith(prefix));
      if (found) return found.callback_data;
    }
    throw new Error(`no button ${prefix}`);
  };
  /** A proposal that waits for a tap (typed income/expense is saved straight away, so tests make it directly). */
  const pend = async (text: string, id = ALICE) => {
    await send(message("/start", id));
    const u = (await t.db.first<{ id: string }>("SELECT id FROM users WHERE telegram_id = ?", id))!;
    const r = await intake(t.db, t.env, createLogger("error"), { id: u.id, timezone: "Asia/Ho_Chi_Minh" }, text, "bot");
    return r.pendingId!;
  };
  const count = async (table: string) => (await t.db.first<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n;
  return {
    ...t,
    calls,
    send,
    message,
    callback,
    sent,
    button,
    count,
    pend,
    setRoute: (r: typeof route) => (route = r),
  };
}

describe("Telegram webhook", () => {
  it("rejects a missing or wrong secret before doing anything", async () => {
    const h = harness();
    expect((await h.send(h.message("cà phê 25k"), "wrong")).status).toBe(401);
    expect((await h.send(h.message("cà phê 25k"), "")).status).toBe(401);
    const viaApp = await app.fetch(
      new Request("https://x.test/telegram/webhook", { method: "POST", body: "{}" }),
      h.env,
    );
    expect(viaApp.status).toBe(401);
    expect([await h.count("users"), await h.count("processed_updates"), h.calls.length]).toEqual([0, 0, 0]);
  });

  it("saves only after confirmation and never twice for retried updates or double taps", async () => {
    const h = harness();
    const id = await h.pend("Hôm qua ăn phở 45k và uống cà phê 30k");
    expect([await h.count("transactions"), await h.count("pending_transactions")]).toEqual([0, 1]);
    const ok = `ok:${id}`;
    const tap = h.callback(ok);
    await h.send(tap);
    await h.send(tap);
    await h.send(h.callback(ok)); // second tap = new update
    expect(await h.count("transactions")).toBe(2);
    expect((await h.db.first<{ b: number }>("SELECT SUM(balance) AS b FROM wallets"))!.b).toBe(-75_000);
  });

  it("changes the category from a button under the confirmation, then saves it", async () => {
    const h = harness();
    await h.send(h.message("/start"));
    const user = (await h.db.first<{ id: string }>("SELECT id FROM users"))!;
    const wallet = (await h.db.first<{ id: string; name: string }>("SELECT id, name FROM wallets LIMIT 1"))!;
    const proposal: Proposal = {
      type: "expense",
      amount: 45_000,
      title: "Thanh toán",
      walletId: wallet.id,
      walletName: wallet.name,
      toWalletId: null,
      toWalletName: null,
      categoryId: null,
      categoryName: "Khác",
      occurredAt: Date.now(),
      date: "2026-12-02",
      frame: { head: "📲 Từ thông báo MB", foot: "" },
    };
    const id = await createPending(h.db, user.id, [proposal], "notification");
    await h.send(h.callback(`cat:${id}:food`));
    const edit = h.calls.filter((c) => c.method === "editMessageText").at(-1)!;
    expect(edit.body.text).toContain("Ăn uống");
    expect(edit.body.text).toContain("Từ thông báo MB");
    const labels = edit.body.reply_markup.inline_keyboard.flat().map((b: { text: string }) => b.text);
    expect(labels).toContain("✓ Ăn uống");
    await h.send(h.callback(`ok:${id}`));
    const row = await h.db.first<{ key: string }>(
      "SELECT c.key FROM transactions x JOIN categories c ON c.id = x.category_id",
    );
    expect(row!.key).toBe("food");
    // after saving, a late tap on the old button changes nothing
    await h.send(h.callback(`cat:${id}:transport`));
    const again = await h.db.first<{ key: string }>(
      "SELECT c.key FROM transactions x JOIN categories c ON c.id = x.category_id",
    );
    expect(again!.key).toBe("food");
  });

  it("a pending entry with no category: one tap on a category saves it there", async () => {
    const h = harness();
    await h.send(h.message("/start"));
    const pid = await h.pend("tiệm Minh Hòa 45k");
    await h.send(h.message("/pending"));
    const buttons = h.calls
      .filter((c) => c.method === "sendMessage")
      .at(-1)!
      .body.reply_markup.inline_keyboard.flat()
      .map((b: { callback_data: string }) => b.callback_data);
    expect(buttons).toContain(`qcat:${pid}:food`);
    expect(buttons.every((d: string) => d.length <= 64)).toBe(true);
    await h.send(h.callback(`qcat:${pid}:food`));
    expect(await h.count("transactions")).toBe(1);
    const row = await h.db.first<{ key: string }>(
      "SELECT c.key FROM transactions x JOIN categories c ON c.id = x.category_id",
    );
    expect(row!.key).toBe("food");
  });

  it("/today shows the day's totals, budgets with room per day, and the latest entries", async () => {
    const h = harness();
    await h.send(h.message("/start"));
    await h.send(h.message("/today"));
    expect(h.sent().at(-1)).toContain("Hôm nay chưa có khoản nào");
    await h.send(h.message("cà phê 25k"));
    await h.send(h.message("/today"));
    expect(h.sent().at(-1)).toContain("Hôm nay");
    expect(h.sent().at(-1)).toContain("25.000");
    expect(h.sent().at(-1)).toContain("Gần nhất");
  });

  it("typed income/expense is saved at once, with fix buttons; a title filed before is remembered", async () => {
    const h = harness();
    await h.send(h.message("tiệm Minh Hòa 45k"));
    const first = h.calls.filter((c) => c.method === "sendMessage").at(-1)!;
    expect(first.body.text).toContain("Đã ghi");
    expect(first.body.text).toContain("Khác");
    // the rules did not know the category, so the buttons to pick one are already open
    const firstLabels = first.body.reply_markup.inline_keyboard.flat().map((b: { text: string }) => b.text);
    expect(firstLabels).toEqual(expect.arrayContaining(["Ăn uống", "Xong"]));
    expect(await h.count("transactions")).toBe(1);
    const id = (await h.db.first<{ id: string }>("SELECT id FROM transactions"))!.id;
    await h.send(h.callback(`ecat:${id}:food`));
    // same title again: no keyword says "food", but the owner already filed it there
    await h.send(h.message("tiệm Minh Hòa 50k"));
    const second = h.calls.filter((c) => c.method === "sendMessage").at(-1)!;
    expect(second.body.text).toContain("Ăn uống");
    expect(second.body.text).not.toContain("Khác");
    // a transfer between wallets still asks first
    const u = (await h.db.first<{ id: string }>("SELECT id FROM users"))!;
    await createWallet(h.db, { userId: u.id, source: "test" }, { name: "Ngân hàng", type: "bank" });
    await h.send(h.message("chuyển 100k từ tiền mặt sang ngân hàng"));
    expect(await h.count("transactions")).toBe(2);
    expect(h.button("ok:")).toMatch(/^ok:/);
  });

  it("switches the wallet with one tap before saving", async () => {
    const h = harness();
    await h.send(h.message("/start"));
    const u = (await h.db.first<{ id: string }>("SELECT id FROM users"))!;
    await createWallet(h.db, { userId: u.id, source: "test" }, { name: "Ngân hàng", type: "bank" });
    const pid = await h.pend("cà phê 25k");
    await h.send(h.message("/pending"));
    const labels = () =>
      h.calls
        .filter((c) => c.method === "sendMessage" || c.method === "editMessageText")
        .at(-1)!
        .body.reply_markup.inline_keyboard.flat()
        .map((b: { text: string }) => b.text);
    expect(labels().some((l: string) => l === "Ngân hàng")).toBe(true);
    const other = h.calls
      .filter((c) => c.method === "sendMessage")
      .at(-1)!
      .body.reply_markup.inline_keyboard.flat()
      .find((b: { text: string }) => b.text === "Ngân hàng");
    await h.send(h.callback(other.callback_data));
    expect(labels().filter((l: string) => l.startsWith("✓")).length).toBe(2); // category and wallet
    await h.send(h.callback(`ok:${pid}`));
    const tx = await h.db.first<{ wallet_id: string }>("SELECT wallet_id FROM transactions");
    expect(other.callback_data.endsWith(tx!.wallet_id.slice(0, 8))).toBe(true);
    // a made-up wallet tag changes nothing
    const pid2 = await h.pend("phở 30k");
    await h.send(h.callback(`wal:${pid2}:zzzzzzzz`));
    await h.send(h.callback(`ok:${pid2}`));
    expect(await h.count("transactions")).toBe(2);
  });

  it("/pending shows what is still waiting, and nothing once it is saved", async () => {
    const h = harness();
    await h.send(h.message("/pending"));
    expect(h.sent().at(-1)).toContain("Không có khoản nào");
    const pid = await h.pend("cà phê 25k");
    await h.send(h.message("/pending"));
    expect(h.sent().at(-1)).toContain("25.000");
    expect(h.button("ok:")).toBe(`ok:${pid}`);
    await h.send(h.callback(`ok:${pid}`));
    await h.send(h.message("/pending"));
    expect(h.sent().at(-1)).toContain("Không có khoản nào");
  });

  it("fixes the category or wallet of a saved transaction with one tap", async () => {
    const h = harness();
    await h.send(h.message("/start"));
    const u = (await h.db.first<{ id: string }>("SELECT id FROM users"))!;
    const bank = await createWallet(h.db, { userId: u.id, source: "test" }, { name: "Ngân hàng", type: "bank" });
    await h.send(h.message("cà phê 25k"));
    const tx = (await h.db.first<{ id: string; wallet_id: string }>("SELECT id, wallet_id FROM transactions"))!;
    // the saved message has a single button; it opens into the menu and folds back
    const labels = () =>
      h.calls
        .filter(
          (c) => c.method === "sendMessage" || c.method === "editMessageReplyMarkup" || c.method === "editMessageText",
        )
        .at(-1)!
        .body.reply_markup.inline_keyboard.flat()
        .map((b: { text: string }) => b.text);
    expect(labels()).toEqual(["Sửa"]);
    await h.send(h.callback(`edit:${tx.id}`));
    expect(labels()).toEqual(expect.arrayContaining(["Hoàn tác", "Xong", "✓ Cà phê / Trà sữa"]));
    await h.send(h.callback(`ecat:${tx.id}:transport`));
    expect(labels()).toEqual(expect.arrayContaining(["✓ Di chuyển", "Xong"]));
    await h.send(h.callback(`fin:${tx.id}`));
    expect(labels()).toEqual(["Sửa"]);
    await h.send(h.callback(`edit:${tx.id}`));
    await h.send(h.callback(`ewal:${tx.id}:${bank.id.slice(0, 8)}`));
    const row = await h.db.first<{ key: string; wallet_id: string }>(
      "SELECT c.key, x.wallet_id FROM transactions x JOIN categories c ON c.id = x.category_id",
    );
    expect(row).toEqual({ key: "transport", wallet_id: bank.id });
    const balances = await h.db.all<{ id: string; balance: number }>("SELECT id, balance FROM wallets");
    expect(balances.find((w) => w.id === bank.id)!.balance).toBe(-25_000);
    expect(balances.find((w) => w.id === tx.wallet_id)!.balance).toBe(0);
    // an expense category cannot be set to a made-up key; nothing changes
    await h.send(h.callback(`ecat:${tx.id}:salary`));
    await h.send(h.callback(`ewal:${tx.id}:zzzzzzzz`));
    const after = await h.db.first<{ key: string }>(
      "SELECT c.key FROM transactions x JOIN categories c ON c.id = x.category_id",
    );
    expect(after!.key).toBe("transport");
  });

  describe("photo and voice", () => {
    const AI = { AI_ENABLED: "true", GEMINI_API_KEY: "fake", GEMINI_MODEL: "m" };
    const geminiReply = (items: unknown[]) =>
      Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ items }) }] } }] });
    const media = (h: ReturnType<typeof harness>, items: unknown[]) => {
      const sentToAi: Array<Record<string, any>> = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      h.setRoute((url, init) => {
        if (url.endsWith("/getFile"))
          return Response.json({ ok: true, result: { file_id: "f", file_path: "files/x.bin", file_size: 10 } });
        if (url.includes("/file/bot")) return new Response(new Uint8Array([1, 2, 3, 4]));
        if (url.includes("generativelanguage")) {
          sentToAi.push(JSON.parse(String(init?.body)));
          return geminiReply(items);
        }
        return undefined;
      });
      return sentToAi;
    };
    const photo = (h: ReturnType<typeof harness>, size = 1000) =>
      h.send({
        update_id: 900 + Math.floor(Math.random() * 1e6),
        message: {
          message_id: 7,
          date: 0,
          chat: { id: ALICE, type: "private" },
          from: { id: ALICE, is_bot: false, first_name: "A" },
          photo: [{ file_id: "f", file_unique_id: "u", width: 10, height: 10, file_size: size }],
        },
      });
    const voice = (h: ReturnType<typeof harness>, duration = 5) =>
      h.send({
        update_id: 900 + Math.floor(Math.random() * 1e6),
        message: {
          message_id: 8,
          date: 0,
          chat: { id: ALICE, type: "private" },
          from: { id: ALICE, is_bot: false, first_name: "A" },
          voice: { file_id: "v", file_unique_id: "u", duration, mime_type: "audio/ogg", file_size: 2000 },
        },
      });

    it("asks to turn AI on first, and sends nothing to Gemini until then", async () => {
      const h = harness(AI);
      const toAi = media(h, []);
      await photo(h);
      expect(h.sent().at(-1)).toContain("bật AI");
      expect(toAi).toHaveLength(0);
    });

    it("reads a receipt photo into a proposal that still needs a tap", async () => {
      const h = harness(AI);
      await h.send(h.message("/start"));
      await h.db.run("UPDATE user_settings SET ai_enabled = 1");
      const toAi = media(h, [{ kind: "expense", amount: 87_000, title: "Highlands Coffee", categoryKey: "food" }]);
      await photo(h);
      expect(toAi).toHaveLength(1);
      expect(toAi[0]!.contents[0].parts[0].inlineData.mimeType).toBe("image/jpeg");
      expect(toAi[0]!.contents[0].parts[0].inlineData.data).toBe("AQIDBA==");
      expect(h.sent().at(-1)).toContain("87.000");
      expect(await h.count("transactions")).toBe(0);
      await h.send(h.callback(h.button("ok:")));
      expect(await h.count("transactions")).toBe(1);
    });

    it("understands a voice message, and says so when nothing is there", async () => {
      const h = harness(AI);
      await h.send(h.message("/start"));
      await h.db.run("UPDATE user_settings SET ai_enabled = 1");
      const toAi = media(h, [{ kind: "expense", amount: 25_000, title: "Cà phê", categoryKey: "food" }]);
      await voice(h);
      expect(toAi[0]!.contents[0].parts[0].inlineData.mimeType).toBe("audio/ogg");
      expect(h.sent().at(-1)).toContain("25.000");
      media(h, []);
      await voice(h);
      expect(h.sent().at(-1)).toContain("không thấy khoản thu chi");
    });

    it("refuses oversized photos and long voice messages without calling the AI", async () => {
      const h = harness(AI);
      await h.send(h.message("/start"));
      await h.db.run("UPDATE user_settings SET ai_enabled = 1");
      const toAi = media(h, []);
      await photo(h, 9_000_000);
      expect(h.sent().at(-1)).toContain("lớn quá");
      await voice(h, 300);
      expect(h.sent().at(-1)).toContain("dài quá");
      expect(toAi).toHaveLength(0);
    });
  });

  it("adds a line about today's spending after the second expense", async () => {
    const h = harness();
    await h.send(h.message("cà phê 25k"));
    expect(h.sent().at(-1)).not.toContain("Hôm nay đã chi");
    await h.send(h.message("phở 45k"));
    expect(h.sent().at(-1)).toContain("Hôm nay đã chi 70.000");
  });

  describe("nợ, mục tiêu, định kỳ và hỏi AI qua chat", () => {
    it("ghi nợ bằng câu thường, trả dần, hoàn tác; “trả tiền nhà” vẫn là khoản chi", async () => {
      const h = harness();
      await h.send(h.message("cho Nam mượn 500k"));
      expect(h.sent().at(-1)).toContain("Nam nợ bạn 500.000");
      expect(await h.count("debts")).toBe(1);
      await h.send(h.message("Nam trả 200k"));
      expect(h.sent().at(-1)).toContain("Còn nợ 300.000");
      await h.send(h.callback(h.button("dbu:")));
      expect((await h.db.first<{ paid: number }>("SELECT paid FROM debts"))!.paid).toBe(0);
      await h.send(h.message("/debt"));
      expect(h.sent().at(-1)).toContain("Người khác nợ bạn: 500.000");
      await h.send(h.callback(h.button("dbp:")));
      expect((await h.db.first<{ status: string }>("SELECT status FROM debts"))!.status).toBe("settled");
      // nobody called "tiền nhà": a normal expense
      await h.send(h.message("trả tiền nhà 3tr"));
      expect(h.sent().at(-1)).toContain("Đã ghi");
      expect(
        (await h.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE type = 'expense'"))!.n,
      ).toBe(1);
    });

    it("ghi nợ chỉ là ghi chú: tiền đã về ngân hàng vẫn tính là thu, không có nút gắn", async () => {
      const h = harness();
      const { createTransaction } = await import("../apps/worker/src/services/ledger");
      await h.send(h.message("/start"));
      const u = (await h.db.first<{ id: string }>("SELECT id FROM users"))!;
      const cash = (await h.db.first<{ id: string }>("SELECT id FROM wallets WHERE type = 'cash'"))!;
      await createTransaction(
        h.db,
        u.id,
        { type: "income", walletId: cash.id, amount: 1_600_000, title: "Nhận tiền" },
        { source: "notification" },
      );
      await h.send(h.message("mượn Hậu 1tr6"));
      expect(h.sent().at(-1)).toContain("Bạn nợ Hậu 1.600.000");
      expect(h.sent().at(-1)).toContain("Chỉ ghi vào sổ nợ để nhớ");
      expect((await h.db.first<{ type: string }>("SELECT type FROM transactions"))!.type).toBe("income");
      expect(await h.count("debts")).toBe(1);
    });

    it("/goal tạo mục tiêu có thanh tiến độ và nạp tiền", async () => {
      const h = harness();
      await h.send(h.message("/goal mua laptop 15tr hạn 31/3"));
      expect(h.sent().at(-1)).toContain("Mua laptop");
      await h.send(h.message("/goal nạp 1tr5 laptop"));
      expect(h.sent().at(-1)).toMatch(/1\.500\.000[\s\S]*10%/);
    });

    it("/sub thêm khoản định kỳ và nói khi nào đến hạn", async () => {
      const h = harness();
      await h.send(h.message("/sub Netflix 260k ngày 5"));
      expect(h.sent().at(-1)).toContain("Đã thêm Netflix 260.000");
      expect(h.sent().at(-1)).toContain("hằng tháng");
      expect(await h.count("subscriptions")).toBe(1);
    });

    it("câu hỏi về tiền được gửi cho AI kèm số liệu tổng, không phải bị coi là giao dịch", async () => {
      const h = harness({ AI_ENABLED: "true", GEMINI_API_KEY: "fake", GEMINI_MODEL: "m" });
      await h.send(h.message("phở 45k"));
      await h.send(h.message("tháng này tiêu gì nhiều nhất?"));
      expect(h.sent().at(-1)).toContain("cần bật AI");
      await h.db.run("UPDATE user_settings SET ai_enabled = 1");
      const prompts: string[] = [];
      h.setRoute((url, init) => {
        if (!url.includes("generativelanguage")) return undefined;
        prompts.push(JSON.parse(String(init?.body)).contents[0].parts[0].text);
        return Response.json({
          candidates: [{ content: { parts: [{ text: "**Ăn uống** là nhiều nhất: 45.000đ." }] } }],
        });
      });
      await h.send(h.message("tháng này tiêu gì nhiều nhất?"));
      expect(prompts[0]).toContain("Ăn uống 45.000đ");
      expect(prompts[0]).toContain("Phở");
      expect(h.sent().at(-1)).toContain("Ăn uống là nhiều nhất");
      expect(h.sent().at(-1)).not.toContain("**");
      expect(await h.count("transactions")).toBe(1);
    });
  });

  it("blocks strangers and group chats", async () => {
    const h = harness({ TELEGRAM_ALLOWED_USER_IDS: String(ALICE) });
    await h.send(h.message("cà phê 25k", BOB));
    await h.send(h.message("/balance", ALICE, "group"));
    expect([await h.count("users"), await h.count("pending_transactions")]).toEqual([0, 0]);
    expect(h.sent().join()).toMatch(/chưa được cấp quyền[\s\S]*chat riêng/);
  });

  it("does not let another user confirm or delete via forged callback data", async () => {
    const h = harness();
    const ok = `ok:${await h.pend("cà phê 25k")}`;
    await h.send(h.callback(ok, BOB));
    expect(await h.count("transactions")).toBe(0);
    await h.send(h.callback(ok, ALICE));
    const id = (await h.db.first<{ id: string }>("SELECT id FROM transactions"))!.id;
    await h.send(h.callback(`del:${id}`, BOB));
    expect((await h.db.first<{ d: number | null }>("SELECT deleted_at AS d FROM transactions"))!.d).toBeNull();
  });

  it("➖ Chi asks once and saves; a transfer picks two wallets and saves after the amount", async () => {
    const h = harness();
    await h.send(h.message("/expense"));
    await h.send(h.message("abc"));
    expect(await h.count("telegram_sessions")).toBe(1);
    expect(h.sent().at(-1)).toContain("chưa thấy số tiền");
    await h.send(h.message("45k ăn phở"));
    expect(await h.count("telegram_sessions")).toBe(0);
    expect(await h.db.first("SELECT type, amount, title, source FROM transactions")).toMatchObject({
      type: "expense",
      amount: 45_000,
      title: "Ăn phở",
      source: "bot",
    });
    // an amount alone is saved too; with no title the category buttons are open
    await h.send(h.message("/income"));
    await h.send(h.message("500k"));
    expect(await h.db.first("SELECT type, amount FROM transactions ORDER BY created_at DESC LIMIT 1")).toMatchObject({
      type: "income",
      amount: 500_000,
    });
    expect(h.button("ecat:")).toMatch(/^ecat:/);

    const u = (await h.db.first<{ id: string }>("SELECT id FROM users"))!;
    const bank = await createWallet(h.db, { userId: u.id, source: "test" }, { name: "Ngân hàng", type: "bank" });
    await h.send(h.message("/transfer"));
    const cash = h.calls
      .at(-1)!
      .body.reply_markup.inline_keyboard.flat()
      .find((b: { text: string }) => b.text.startsWith("Tiền mặt")).callback_data;
    await h.send(h.callback(cash));
    // two wallets: the other one is the only destination, so the next question is the amount
    expect(h.sent().at(-1)).toContain("Chuyển bao nhiêu");
    await h.send(h.callback("nav:back"));
    await h.send(h.callback(`w:${bank.id}`));
    await h.send(h.message("100k"));
    const t = await h.db.first<{ wallet_id: string; to_wallet_id: string; amount: number }>(
      "SELECT wallet_id, to_wallet_id, amount FROM transactions WHERE type = 'transfer'",
    );
    expect(t).toMatchObject({ to_wallet_id: bank.id, amount: 100_000 });
    expect(h.sent().at(-1)).toContain("Đã chuyển");
    expect(h.button("del:")).toBe(
      `del:${(await h.db.first<{ id: string }>("SELECT id FROM transactions WHERE type = 'transfer'"))!.id}`,
    );
    await h.send(h.message("/transfer"));
    await h.send(h.message("/cancel"));
    expect(await h.count("telegram_sessions")).toBe(0);
  });

  it("📊 Tổng quan also shows the debt book, bills due soon and entries waiting; 📒 Sổ nợ opens the book", async () => {
    const h = harness();
    await h.send(h.message("cho Nam mượn 500k"));
    await h.pend("cà phê 25k");
    await h.send(h.message("/sub Netflix 260k ngày 5"));
    // due in two days, whatever the date the tests run on
    const due = new Date(Date.now() + 7 * 3600_000 + 2 * 86_400_000).toISOString().slice(0, 10);
    await h.db.run("UPDATE subscriptions SET next_due_date = ?", due);
    await h.send(h.message("📊 Tổng quan"));
    const text = h.sent().at(-1)!;
    expect(text).toContain("người khác nợ bạn 500.000");
    expect(text).toContain("1 khoản đang chờ");
    expect(text).toMatch(/Netflix 260\.000/);
    await h.send(h.message("📒 Sổ nợ"));
    expect(h.sent().at(-1)).toContain("Người khác nợ bạn");
    // the reminder about waiting entries carries a button that lists them
    await h.send(h.callback("pnd:"));
    expect(h.button("ok:")).toMatch(/^ok:/);
  });

  it("answers every documented command", async () => {
    const h = harness();
    const commands =
      "start help menu add income expense transfer balance wallet today week month year budget saving subscription history search report undo settings login".split(
        " ",
      );
    for (const c of commands) {
      const before = h.calls.length;
      expect((await h.send(h.message(`/${c}`))).status).toBe(200);
      expect(`${c}:${h.calls.length > before}`).toBe(`${c}:true`);
    }
    expect(h.sent().join()).not.toMatch(/Đã xảy ra lỗi|Lệnh không tồn tại/);
  });
});

describe("allowed group", () => {
  const GROUP = -1001234567890;
  const setup = (extra = {}) => {
    const h = harness({ TELEGRAM_ALLOWED_USER_IDS: String(ALICE), TELEGRAM_ALLOWED_GROUP_ID: String(GROUP), ...extra });
    let u = 500;
    const say = (text: string, id = ALICE, chat = GROUP) => h.send(h.message(text, id, "supergroup", u++, chat));
    const tap = (data: string, id = ALICE) =>
      h.send({
        update_id: u++,
        callback_query: {
          id: String(u),
          chat_instance: "1",
          data,
          from: { id, is_bot: false, first_name: "A" },
          message: { message_id: 5, date: 1, chat: { id: GROUP, type: "supergroup" }, text: "x" },
        },
      });
    return { ...h, say, tap };
  };

  it("works for the owner and replies inside the group", async () => {
    const h = setup();
    await h.say("cà phê 25k");
    expect(await h.count("transactions")).toBe(1);
    expect(h.calls.filter((c) => c.method === "sendMessage").every((c) => c.body.chat_id === GROUP)).toBe(true);
  });

  it("ignores strangers, their button taps, other groups' text and other bots", async () => {
    const h = setup();
    await h.say("cà phê 25k", BOB);
    await h.say("/balance", BOB);
    await h.say("cà phê 25k", ALICE, -999);
    await h.say("/balance@some_other_bot");
    await h.say("/weather");
    await h.say("hôm nay trời đẹp quá");
    expect([h.sent().length, await h.count("pending_transactions")]).toEqual([0, 0]);
    await h.say("cà phê 25k");
    await h.tap(h.button("edit:"), BOB);
    expect(h.calls.some((c) => c.method === "editMessageReplyMarkup")).toBe(false);
    expect((await h.db.first<{ d: number | null }>("SELECT deleted_at AS d FROM transactions"))!.d).toBeNull();
  });

  it("tells only the owner the id of a group that is not allowed yet", async () => {
    const h = setup({ TELEGRAM_ALLOWED_GROUP_ID: "" });
    await h.say("/balance", BOB);
    expect(h.sent().join()).not.toContain(String(GROUP));
    await h.say("/balance");
    expect(h.sent().join()).toContain(String(GROUP));
    expect(await h.count("users")).toBe(0);
  });

  it("never posts the login link or a web_app button into the group", async () => {
    const h = setup();
    await h.say("/login@test_bot");
    const links = h.calls.filter((c) => String(c.body.text).includes("/login#"));
    expect(links.map((c) => c.body.chat_id)).toEqual([ALICE]);
    await h.say("/menu");
    await h.say("🖥 Mở Dashboard");
    expect(JSON.stringify(h.calls.filter((c) => c.body.chat_id === GROUP).map((c) => c.body))).not.toContain("web_app");
  });
});

describe("chat formatting", () => {
  it("escapes user text in every HTML message", async () => {
    const h = harness();
    await h.send(h.message("<b>hack</b> & <a href=x> 25k"));
    await h.send(h.message("/history"));
    await h.send(h.message("/search <i>"));
    await h.send(h.message("/undo"));
    await h.send(h.callback(h.button("del:")));
    const html = h.calls.filter((c) => c.body.parse_mode === "HTML").map((c) => String(c.body.text));
    expect(html.length).toBeGreaterThanOrEqual(5);
    // after removing the tags the bot itself emits, no angle bracket may remain
    for (const text of html) expect(text.replace(/<\/?(b|i|code)>/g, "")).not.toMatch(/[<>]/);
    expect(html.join()).toContain("&lt;b&gt;");
  });

  it("shows the wallet balance after saving", async () => {
    const h = harness();
    await h.send(h.message("cà phê 25k"));
    expect(h.sent().at(-1)).toMatch(/Đã ghi[\s\S]*Tiền mặt: <b>-25.000/);
  });
});

describe("/shortcut", () => {
  const tokenIn = (html: string) => html.match(/<code>([\w-]{30,})<\/code>/)![1]!;
  const post = (h: ReturnType<typeof harness>, token: string) =>
    app.fetch(
      new Request("https://finance.example.test/api/v1/ingest/notification", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ app: "MB", message: "OTP 123456" }),
      }),
      h.env,
    );

  it("gives a working token once, in private chat, and /shortcut off revokes it", async () => {
    const h = harness();
    await h.send(h.message("/shortcut"));
    const text = h.sent().at(-1)!;
    expect(text).toContain("/api/v1/ingest/notification");
    const token = tokenIn(text);
    expect((await post(h, token)).status).toBe(200);
    expect(h.calls.at(-1)!.body.protect_content).toBe(true);

    await h.send(h.message("/shortcut"));
    expect((await post(h, token)).status).toBe(401);
    const second = tokenIn(h.sent().at(-1)!);
    expect(second).not.toBe(token);
    expect((await post(h, second)).status).toBe(200);

    await h.send(h.message("/shortcut off"));
    expect((await post(h, second)).status).toBe(401);
  });
  it("is not available to strangers", async () => {
    const h = harness();
    await h.send(h.message("/shortcut", 9999));
    expect(await h.count("ingest_tokens")).toBe(0);
  });

  it("/clear deletes the latest messages in batches of 100 and only in a private chat", async () => {
    const h = harness();
    await h.send(h.message("/start")); // update ids 1..: the next /clear is message 2
    const before = h.calls.length;
    await h.send(h.message("/clear"));
    const deletes = h.calls.slice(before).filter((c) => c.method === "deleteMessages");
    expect(deletes).toHaveLength(1); // only ids 1..2 exist
    expect(deletes[0]!.body.message_ids).toEqual([1, 2]);
    expect(h.sent().at(-1)).toContain("Đã dọn chat");

    const big = h.message("/clear 1000", ALICE, "private", 450);
    const mark = h.calls.length;
    await h.send(big);
    const batches = h.calls.slice(mark).filter((c) => c.method === "deleteMessages");
    expect(batches).toHaveLength(5); // capped at 500 messages
    expect(batches[0]!.body.message_ids).toHaveLength(100);
    expect(batches[0]!.body.message_ids.at(-1)).toBe(450);

    const group = h.calls.length;
    await h.send(h.message("/clear", ALICE, "group", 900, -100));
    expect(h.calls.slice(group).some((c) => c.method === "deleteMessages")).toBe(false);
  });

  it("/skipped lists notifications the bot ignored", async () => {
    const h = harness();
    await h.send(h.message("/skipped"));
    expect(h.sent().at(-1)).toContain("Chưa có thông báo nào bị bỏ qua");
    const u = (await h.db.first<{ id: string }>("SELECT id FROM users"))!;
    await h.db.run(
      "INSERT INTO skipped_notifications (user_id, app, excerpt, created_at) VALUES (?, 'MoMo', 'MB Bank nâng cấp <b>', ?)",
      u.id,
      Date.now(),
    );
    await h.send(h.message("/skipped"));
    expect(h.sent().at(-1)).toContain("MoMo");
    expect(h.sent().at(-1)).toContain("nâng cấp &lt;b&gt;");
  });
});
