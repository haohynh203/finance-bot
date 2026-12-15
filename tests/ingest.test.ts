import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../apps/worker/src/index";
import { confirmPending, setPendingCategory } from "../apps/worker/src/services/intake";
import { createIngestToken, revokeIngestToken } from "../apps/worker/src/services/ingest";
import { createWallet, getWallet } from "../apps/worker/src/services/wallets";
import { runScheduled } from "../apps/worker/src/cron/scheduler";
import { BOB, TEST_SECRET, makeEnv, makeUser } from "./helpers/fixtures";

// Notification texts are MADE UP in typical bank styles; no real account data.
// looks like money moving between the owner's own wallets, so it is asked about instead of saved
const MOVE = "GD: -50,000VND ND: Nap tien vao vi MOMO";
const MB = "TK 0123456789|GD: -45,000VND 02/12/26 08:15|SD: 1,234,567VND|ND: CAFE HIGHLANDS";

async function setup(extra = {}) {
  const t = makeEnv(extra);
  const u = await makeUser(t.db);
  const token = await createIngestToken(t.db, TEST_SECRET, u.user.id);
  const telegram: Array<{ text: string; buttons?: Array<Array<{ text: string; callback_data?: string }>> }> = [];
  let gemini: ((url: string) => Response) | null = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body?: string }) => {
      if (String(url).includes("api.telegram.org")) {
        const b = JSON.parse(init!.body!);
        telegram.push({ text: b.text, buttons: b.reply_markup?.inline_keyboard });
        return new Response(JSON.stringify({ ok: true, result: {} }));
      }
      if (gemini) return gemini(String(url));
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
  const post = (body: unknown, auth: string | null = token, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request("https://finance.example.test/api/v1/ingest/notification", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(auth ? { authorization: `Bearer ${auth}` } : {}),
          ...headers,
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      t.env,
    );
  const count = async (table: string) => (await t.db.first<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n;
  return { ...t, ...u, token, telegram, post, count, setGemini: (f: typeof gemini) => (gemini = f) };
}
const status = async (r: Response) => ((await r.json()) as { data?: { status: string } }).data?.status;

afterEach(() => vi.unstubAllGlobals());

describe("nhận thông báo từ điện thoại", () => {
  it("từ chối khi thiếu, sai hoặc đã thu hồi mã", async () => {
    const t = await setup();
    expect((await t.post({ app: "MB", message: MB }, null)).status).toBe(401);
    expect((await t.post({ app: "MB", message: MB }, "sai-ma")).status).toBe(401);
    await revokeIngestToken(t.db, t.user.id);
    expect((await t.post({ app: "MB", message: MB })).status).toBe(401);
    expect(t.telegram).toHaveLength(0);
    expect(await t.count("pending_transactions")).toBe(0);
  });

  it("mã chỉ lưu dạng băm và không dùng được như phiên đăng nhập", async () => {
    const t = await setup();
    const stored = await t.db.all<{ token_hash: string }>("SELECT token_hash FROM ingest_tokens");
    expect(stored).toHaveLength(1);
    expect(stored[0]!.token_hash).not.toContain(t.token);
    const api = await app.fetch(
      new Request("https://finance.example.test/api/v1/wallets", { headers: { authorization: `Bearer ${t.token}` } }),
      t.env,
    );
    expect(api.status).toBe(401);
  });

  it("tạo mã mới thì mã cũ hết hiệu lực", async () => {
    const t = await setup();
    const fresh = await createIngestToken(t.db, TEST_SECRET, t.user.id);
    expect((await t.post({ app: "MB", message: MB })).status).toBe(401);
    expect((await t.post({ app: "MB", message: MB }, fresh)).status).toBe(200);
  });

  it("thông báo rõ ràng được lưu ngay, kèm nút sửa và hoàn tác", async () => {
    const t = await setup();
    const res = await t.post({ app: "MB Bank", title: "Biến động số dư", message: MB });
    expect(await status(res)).toBe("saved");
    expect(await t.count("transactions")).toBe(1);
    const row = await t.db.first<{ id: string; source: string; amount: number; type: string }>(
      "SELECT id, source, amount, type FROM transactions",
    );
    expect(row).toMatchObject({ source: "notification", amount: 45_000, type: "expense" });
    expect((await getWallet(t.db, t.user.id, t.bank.id)).balance).toBe(-45_000);
    expect((await getWallet(t.db, t.user.id, t.cash.id)).balance).toBe(0);
    const msg = t.telegram[0]!;
    expect(msg.text).toContain("Đã ghi");
    expect(msg.text).toContain("45.000");
    expect(msg.text).not.toContain("0123456789");
    const data = msg.buttons!.flat().map((b) => b.callback_data!);
    // one button until the owner opens it
    expect(data).toEqual([`edit:${row!.id}`]);
    expect(data.every((d) => d.length <= 64)).toBe(true);
  });

  const MOMO_FROM_BANK =
    "Thông báo VCB Số dư TK VCB 0011 -10,000 VND lúc 16:37:32. Số dư 1,241,320 VND. Ref Ecom.EW26120201989505.MOMO.0376747546.CashIn.6dae0d54b678";

  it("MoMo lấy tiền từ ngân hàng (CashIn) là khoản chi ở ngân hàng; thông báo MoMo của cùng khoản bị bỏ qua", async () => {
    const t = await setup();
    const momo = await createWallet(t.db, t.ctx, { name: "Ví trả sau Momo", type: "ewallet" });
    // "paid through MoMo" could be anything: the owner is asked, and confirms
    expect(await status(await t.post({ app: "VCB Digibank", message: MOMO_FROM_BANK }))).toBe("queued");
    const pending = await t.db.first<{ id: string }>("SELECT id FROM pending_transactions");
    await confirmPending(t.db, t.user.id, pending!.id);
    const row = await t.db.first<{ type: string; wallet_id: string; to_wallet_id: string | null; title: string }>(
      "SELECT type, wallet_id, to_wallet_id, title FROM transactions ",
    );
    expect(row).toEqual({ type: "expense", wallet_id: t.bank.id, to_wallet_id: null, title: "Thanh toán qua MoMo" });
    expect((await getWallet(t.db, t.user.id, momo.id)).balance).toBe(0);
    // MoMo then reports the same payment: already counted once
    const other = await t.post({ app: "MoMo", message: "Thanh toán thành công 10.000đ cho Highlands" });
    expect(await status(other)).toBe("ignored");
    expect(await t.count("transactions")).toBe(1);
    expect(t.telegram).toHaveLength(1);
  });

  it("MoMo báo trước, ngân hàng báo sau: khoản chi được chuyển sang ví ngân hàng, không ghi hai lần", async () => {
    const t = await setup();
    const momo = await createWallet(t.db, t.ctx, { name: "Ví trả sau Momo", type: "ewallet" });
    expect(await status(await t.post({ app: "MoMo", message: "Thanh toán thành công 10.000đ cho Highlands" }))).toBe(
      "queued",
    );
    const pending = await t.db.first<{ id: string }>("SELECT id FROM pending_transactions");
    await confirmPending(t.db, t.user.id, pending!.id);
    expect(await status(await t.post({ app: "VCB Digibank", message: MOMO_FROM_BANK }))).toBe("saved");
    const rows = await t.db.all<{ wallet_id: string }>(
      "SELECT wallet_id FROM transactions WHERE deleted_at IS NULL AND amount = 10000",
    );
    expect(rows).toEqual([{ wallet_id: t.bank.id }]);
    expect((await getWallet(t.db, t.user.id, momo.id)).balance).toBe(0);
    expect((await getWallet(t.db, t.user.id, t.bank.id)).balance).toBe(-10_000);
    expect(t.telegram.at(-1)!.text).toContain("Đã chuyển sang Ngân hàng");
  });

  it("vừa ghi tay cùng số tiền thì thông báo ngân hàng chỉ hỏi lại, không ghi trùng", async () => {
    const { createTransaction } = await import("../apps/worker/src/services/ledger");
    const t = await setup();
    await createTransaction(
      t.db,
      t.user.id,
      { type: "expense", walletId: t.bank.id, amount: 45_000, title: "Cà phê" },
      { source: "bot" },
    );
    expect(await status(await t.post({ app: "MB", message: MB }))).toBe("queued");
    expect(t.telegram[0]!.text).toContain("Bạn vừa ghi tay “Cà phê”");
    expect(await t.count("transactions")).toBe(1);
  });

  it("thông báo đáng ngờ chỉ tạo đề xuất để bạn bấm Lưu", async () => {
    const t = await setup();
    expect(await status(await t.post({ app: "MB Bank", message: MOVE }))).toBe("queued");
    expect(await t.count("transactions")).toBe(0);
    const pending = await t.db.first<{ id: string; expires_at: number }>(
      "SELECT id, expires_at FROM pending_transactions",
    );
    expect(t.telegram[0]!.buttons!.flat().some((b) => b.callback_data === `ok:${pending!.id}`)).toBe(true);
    expect(pending!.expires_at - Date.now()).toBeGreaterThan(20 * 3600_000);
    await confirmPending(t.db, t.user.id, pending!.id);
    expect(await t.count("transactions")).toBe(1);
  });

  it("thông báo nhận tiền là khoản thu", async () => {
    const t = await setup();
    await t.post({ app: "MB Bank", message: "TK 0123456789 GD: +2,000,000VND ND: LUONG SD: 3,000,000VND" });
    expect(t.telegram[0]!.text).toContain("+2.000.000");
  });

  it("sổ nợ chỉ là ghi chú: tiền nhận khớp khoản vừa mượn cũng không có nút gắn nợ", async () => {
    const { createDebt } = await import("../apps/worker/src/services/debts");
    const t = await setup();
    await t.post({ app: "MB Bank", message: "TK 0123456789 GD: +300,000VND ND: TRA TIEN SD: 3,000,000VND" });
    expect(JSON.stringify(t.telegram[0]!.buttons)).not.toContain("dbk:");
    await createDebt(t.db, t.ctx, "Asia/Ho_Chi_Minh", {
      person: "Hậu",
      direction: "borrowed",
      amount: 1_600_000,
    });
    await t.post({ app: "MB Bank", message: "TK 0123456789 GD: +1,600,000VND ND: HAU CK SD: 4,600,000VND" });
    expect(JSON.stringify(t.telegram[1]!.buttons)).not.toContain("dbk:");
  });

  it("khoản chưa biết thuộc mục nào thì hỏi chọn mục, không ghi sẵn vào Khác", async () => {
    const t = await setup();
    expect(await status(await t.post({ app: "VCB Digibank", message: MOMO_FROM_BANK }))).toBe("queued");
    expect(await t.count("transactions")).toBe(0);
    expect(await t.count("pending_transactions")).toBe(1);
    const labels = t.telegram[0]!.buttons!.flat().map((b) => b.text);
    expect(labels).toContain("Ăn uống");
    expect(labels.filter((l) => l.startsWith("✓")).every((l) => l.includes("Ngân hàng"))).toBe(true); // only the wallet is ticked
  });

  it("gửi lại cùng thông báo không tạo thêm đề xuất", async () => {
    const t = await setup();
    expect(await status(await t.post({ app: "MB", message: MB }))).toBe("saved");
    expect(await status(await t.post({ app: "MB", message: MB }))).toBe("duplicate");
    expect(await status(await t.post({ app: "MB", message: MB.toLowerCase() }))).toBe("duplicate");
    expect(await t.count("pending_transactions")).toBe(1);
    expect(t.telegram).toHaveLength(1);
    // the same amount again within minutes might be the other end of one payment: it is asked about, not saved
    expect(await status(await t.post({ app: "MB", message: MB.replace("08:15", "09:40") }))).toBe("queued");
    expect(await t.count("pending_transactions")).toBe(2);
  });

  it("bỏ qua OTP: không lưu, không gửi đi đâu", async () => {
    const t = await setup();
    expect(await status(await t.post({ app: "MB", message: "Ma OTP cua ban la 482913. Khong chia se." }))).toBe(
      "ignored",
    );
    expect(t.telegram).toHaveLength(0);
    expect(await t.count("pending_transactions")).toBe(0);
    expect(await t.count("ingest_events")).toBe(0);
  });

  it("thông báo nâng cấp, bảo trì hệ thống bị bỏ qua, không hỏi và không tốn AI", async () => {
    const t = await setup();
    const message =
      "MB Bank nâng cấp 00:00 06/12 Ngân hàng Quân Đội (MB Bank) nâng cấp 00:00 đến 02:30 CN. Bạn nạp sẵn tiền vào Ví MoMo để thanh toán không gián đoạn.";
    expect(await status(await t.post({ app: "MoMo", message }))).toBe("ignored");
    expect(t.telegram).toHaveLength(0);
    expect(await t.count("skipped_notifications")).toBe(1);
  });

  it("thông báo không có số tiền và không giống giao dịch bị bỏ qua dù không có từ quảng cáo nào", async () => {
    const t = await setup();
    expect(await status(await t.post({ app: "Zalo", message: "Hôm nay trời đẹp, mở app để xem tin mới" }))).toBe(
      "ignored",
    );
    expect(t.telegram).toHaveLength(0);
    // an account movement without an amount still gets asked about
    expect(await status(await t.post({ app: "MB", message: "Tài khoản 0123456789012 có biến động" }))).toBe(
      "unreadable",
    );
  });

  it("thông báo lạ: AI bật thì được hỏi một lần, không ra giao dịch thì bỏ qua, ra giao dịch thì ghi", async () => {
    const t = await setup({ AI_ENABLED: "true", GEMINI_API_KEY: "fake", GEMINI_MODEL: "m" });
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    let asked = 0;
    t.setGemini(() => {
      asked++;
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [] }) }] } }] });
    });
    expect(await status(await t.post({ app: "Zalo", message: "Hôm nay trời đẹp lắm" }))).toBe("ignored");
    expect(asked).toBe(1);
    expect(t.telegram).toHaveLength(0);
    expect(await t.count("skipped_notifications")).toBe(1);
  });

  it("“Không phải quảng cáo”: loại thông báo đó lần sau được hỏi thay vì bỏ qua", async () => {
    const { allowSkipped } = await import("../apps/worker/src/services/ingest");
    const t = await setup();
    const message = "Quà tặng tri ân 06/12: nhận ngay ưu đãi";
    expect(await status(await t.post({ app: "MB", message }))).toBe("ignored");
    const row = (await t.db.first<{ id: number }>("SELECT id FROM skipped_notifications"))!;
    await allowSkipped(t.db, t.user.id, row.id);
    expect(await t.count("skipped_notifications")).toBe(0);
    // same kind of text with other digits: now it is asked about
    expect(await status(await t.post({ app: "MB", message: message.replace("06/12", "09/12") }))).toBe("unreadable");
    expect(t.telegram.at(-1)!.text).toContain("chưa đọc được");
    // another app is still skipped
    expect(await status(await t.post({ app: "Zalo", message }))).toBe("ignored");
  });

  it("không đọc được thì gửi lại nguyên văn đã che số dài, không ghi gì", async () => {
    const t = await setup();
    const r = await t.post({ app: "MB", message: "Tài khoản 0123456789012 có biến động, vui lòng kiểm tra" });
    expect(await status(r)).toBe("unreadable");
    expect(t.telegram[0]!.text).toContain("chưa đọc được");
    expect(t.telegram[0]!.text).toContain("biến động");
    expect(t.telegram[0]!.text).not.toContain("0123456789012");
    expect(await t.count("pending_transactions")).toBe(0);
  });

  it("nội dung thông báo không chèn được HTML vào tin Telegram", async () => {
    const t = await setup();
    await t.post({ app: "MB", message: "GD: -45,000VND ND: <b>x</b><a href='http://e.vn'>bấm</a>" });
    expect(t.telegram[0]!.text).not.toContain("<a href");
    expect(t.telegram[0]!.text).toContain("&lt;b&gt;");
  });

  it("MoMo vào ví MoMo; chưa có ví MoMo thì không ghi nhầm sang ví khác", async () => {
    const t = await setup();
    const miss = await t.post({ app: "MoMo", message: "Thanh toán thành công 30.000đ cho Highlands" });
    expect(await status(miss)).toBe("unreadable");
    expect(t.telegram[0]!.text).toContain("Chưa có ví");
    expect(await t.count("pending_transactions")).toBe(0);

    const momo = await createWallet(t.db, t.ctx, { name: "MoMo", type: "ewallet" });
    await t.post({ app: "MoMo", message: "Thanh toán thành công 31.000đ cho Highlands" });
    const p = await t.db.first<{ payload: string }>("SELECT payload FROM pending_transactions");
    expect(JSON.parse(p!.payload)[0]).toMatchObject({ walletId: momo.id, amount: 31_000, type: "expense" });
  });

  it("nhắc khi nghi là chuyển giữa các ví", async () => {
    const t = await setup();
    await t.post({ app: "MB", message: "GD: -50,000VND ND: Nap tien vao vi MOMO" });
    expect(t.telegram[0]!.text).toContain("/transfer");
  });

  it("thông báo chung chung “có thông báo mới” bị bỏ qua, không làm phiền", async () => {
    const t = await setup();
    const r = await t.post({ app: "VCB Digibank", message: "Quý khách nhận được thông báo mới" });
    expect(await status(r)).toBe("ignored");
    expect(t.telegram).toHaveLength(0);
    expect(await t.count("ingest_events")).toBe(0);
  });

  it("quảng cáo của app ngân hàng bị bỏ qua, không nhắn, không tốn lượt AI", async () => {
    const t = await setup({ AI_ENABLED: "true", GEMINI_API_KEY: "fake", GEMINI_MODEL: "m" });
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    const ad = "Ưu đãi giảm tới 100.000 VND vé tàu, xe khách. Mở App giao dịch ngay!";
    expect(await status(await t.post({ app: "VCB Digibank", message: ad }))).toBe("ignored");
    expect(t.telegram).toHaveLength(0);
    expect(await t.count("ingest_events")).toBe(0);
  });

  it("tin hỏi lại có trích đoạn thông báo gốc, đã che số dài", async () => {
    const t = await setup();
    await t.post({ app: "MB", message: "TK 0123456789|GD: -45,000VND|ND: CAFE HIGHLANDS nap tien vao vi" });
    expect(t.telegram[0]!.text).toContain("CAFE HIGHLANDS");
    expect(t.telegram[0]!.text).not.toContain("0123456789");
  });

  it("chỉ nhắc /transfer khi nghi chuyển ví, không nhắc với khoản thường", async () => {
    const t = await setup();
    await t.post({ app: "MB", message: MB });
    expect(t.telegram[0]!.text).not.toContain("/transfer");
    await createWallet(t.db, t.ctx, { name: "MoMo", type: "ewallet" });
    await t.post({ app: "MoMo", message: "Thanh toán thành công 31.000đ cho Highlands" });
    expect(t.telegram[1]!.text).not.toContain("/transfer");
  });

  it("cảnh báo khi cùng số tiền vừa có thông báo từ app khác", async () => {
    const t = await setup();
    await t.post({ app: "MB", message: "GD: -50,000VND ND: CAFE" });
    expect(t.telegram[0]!.text).not.toContain("cùng số tiền");
    await t.post({ app: "MB Bank", message: "Số dư giảm 50,000VND, thanh toán MOMO" });
    expect(t.telegram[1]!.text).toContain("cùng số tiền");
    await t.post({ app: "MB", message: "GD: -51,000VND ND: CAFE" });
    expect(t.telegram[2]!.text).not.toContain("cùng số tiền");
  });

  it("tin xác nhận có nút chọn danh mục; chọn xong thì lưu đúng danh mục", async () => {
    const t = await setup();
    await t.post({ app: "MB", message: "GD: -45,000VND ND: CK nap tien vao vi" });
    const buttons = t.telegram[0]!.buttons!.flat().map((b) => b.callback_data!);
    const pendingId = (await t.db.first<{ id: string }>("SELECT id FROM pending_transactions"))!.id;
    expect(buttons).toContain(`qcat:${pendingId}:food`); // no category chosen yet: one tap picks and saves
    expect(buttons).toContain(`ok:${pendingId}`);
    expect(buttons.every((d) => d.length <= 64)).toBe(true);
    const p = await setPendingCategory(t.db, t.user.id, pendingId, "food");
    expect(p.categoryName).toBe("Ăn uống");
    expect(p.frame?.head).toContain("thông báo");
    await confirmPending(t.db, t.user.id, pendingId);
    const row = await t.db.first<{ key: string }>(
      "SELECT c.key FROM transactions x JOIN categories c ON c.id = x.category_id",
    );
    expect(row!.key).toBe("food");
    // already saved: the buttons no longer work, and income categories do not fit an expense
    await expect(setPendingCategory(t.db, t.user.id, pendingId, "transport")).rejects.toThrow();
  });

  it("không đổi được sang danh mục khác loại hoặc của người khác", async () => {
    const t = await setup();
    await t.post({ app: "MB", message: "GD: -45,000VND ND: CK nap tien vao vi" });
    const pendingId = (await t.db.first<{ id: string }>("SELECT id FROM pending_transactions"))!.id;
    await expect(setPendingCategory(t.db, t.user.id, pendingId, "salary")).rejects.toThrow();
    const bob = await makeUser(t.db, BOB);
    await expect(setPendingCategory(t.db, bob.user.id, pendingId, "food")).rejects.toThrow();
  });

  it("nhờ AI khi quy tắc không chắc, nếu đã bật AI", async () => {
    const t = await setup({ AI_ENABLED: "true", GEMINI_API_KEY: "fake", GEMINI_MODEL: "m" });
    const text = "Bạn vừa chi tiêu qua thẻ tại GRAB, hết 70 nghìn đồng";
    // AI off: the owner is told it cannot be read, nothing is guessed
    expect(await status(await t.post({ app: "MB", message: text }))).toBe("unreadable");
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    t.setGemini(() =>
      Response.json({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    items: [{ kind: "expense", amount: 70_000, title: "Grab", categoryKey: "transport" }],
                  }),
                },
              ],
            },
          },
        ],
      }),
    );
    expect(await status(await t.post({ app: "MB", message: `${text}, lúc 09:00` }))).toBe("queued");
    expect(t.telegram.at(-1)!.text).toContain("AI đọc");
    expect(t.telegram.at(-1)!.text).toContain("70.000");
    expect(await t.count("transactions")).toBe(0);
  });

  it("giới hạn kích thước và định dạng", async () => {
    const t = await setup();
    expect((await t.post("x".repeat(20_000))).status).toBeGreaterThanOrEqual(400);
    expect((await t.post("không phải json")).status).toBe(400);
    expect((await t.post({ message: "x" }, t.token, { "content-type": "text/plain" })).status).toBe(400);
  });

  it("người dùng bị chặn không gửi được", async () => {
    const t = await setup();
    await t.db.run("UPDATE users SET status = 'blocked'");
    expect((await t.post({ app: "MB", message: MB })).status).toBe(403);
  });

  it("mã của người này không ảnh hưởng người kia", async () => {
    const t = await setup();
    const bob = await makeUser(t.db, BOB);
    await t.post({ app: "MB", message: MB });
    const mine = await t.db.all<{ user_id: string }>("SELECT user_id FROM pending_transactions");
    expect(mine.map((r) => r.user_id)).toEqual([t.user.id]);
    expect(bob.user.id).not.toBe(t.user.id);
  });

  it("gửi Telegram lỗi thì báo lỗi, huỷ đề xuất và cho gửi lại", async () => {
    const t = await setup();
    const ok = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 400 })),
    );
    const failed = await t.post({ app: "MB", message: MOVE });
    expect(failed.status).toBe(503);
    expect(await t.count("pending_transactions")).toBe(0);
    expect(await t.count("ingest_events")).toBe(0);
    vi.stubGlobal("fetch", ok);
    expect(await status(await t.post({ app: "MB", message: MOVE }))).toBe("queued");
  });

  it("/pending và nhắc hằng ngày cho các khoản thông báo chưa xác nhận", async () => {
    const t = await setup();
    await t.post({ app: "MB", message: MOVE });
    const sent: string[] = [];
    const send = async (_e: unknown, _c: unknown, text: string) => void sent.push(text);
    // just created: no nudge yet
    await runScheduled(t.env, Date.now(), send as never);
    expect(sent.filter((x) => x.includes("chờ bạn xác nhận"))).toHaveLength(0);
    // 5 hours later (inside the 24h window, after reminder hour in any timezone sweep)
    await t.db.run("UPDATE pending_transactions SET created_at = created_at - 6 * 3600000");
    await t.db.run("UPDATE user_settings SET reminder_hour = 0");
    await runScheduled(t.env, Date.now(), send as never);
    await runScheduled(t.env, Date.now(), send as never);
    expect(sent.filter((x) => x.includes("chờ bạn xác nhận"))).toHaveLength(1);
  });

  it("dọn dấu vết gửi lại sau một giờ", async () => {
    const t = await setup();
    await t.post({ app: "MB", message: MB });
    expect(await t.count("ingest_events")).toBe(1);
    await runScheduled(t.env, Date.now() + 2 * 3600_000, async () => {});
    expect(await t.count("ingest_events")).toBe(0);
  });
});
