import { describe, expect, it, vi } from "vitest";
import { parseTransactionText } from "../packages/shared/src";
import { intake } from "../apps/worker/src/services/intake";
import { createLogger } from "../apps/worker/src/utils/logger";
import { makeEnv, makeUser } from "./helpers/fixtures";

const TODAY = "2026-11-26";
const parse = (s: string) => parseTransactionText(s, TODAY);

describe("everyday phrasing", () => {
  it.each([
    ["tối qua nhậu hết 200k", "Nhậu", "2026-11-25"],
    ["sáng nay ăn bánh mì hết 20k", "Ăn bánh mì", TODAY],
    ["vừa đổ xăng 50 nghìn bằng tiền mặt", "Đổ xăng", TODAY],
    ["trưa qua ăn cơm mất 35k", "Ăn cơm", "2026-11-25"],
    ["toi qua nhau het 200k", "Nhau", "2026-11-25"],
    ["mới mua sách 90k", "Mua sách", TODAY],
  ])("%s", (text, title, date) => expect(parse(text).items).toMatchObject([{ kind: "expense", title, date }]));

  it("keeps words that only look like fillers", () => {
    expect(parse("mua vừa lì xì mới 50k").items[0]!.title).toBe("Mua vừa lì xì mới");
    expect(parse("mua váy 200k").items).toMatchObject([{ kind: "expense", amount: 200_000 }]);
  });

  it.each(["mẹ cho 500k", "bố mới cho 1tr", "ba cho tiền 200k", "sếp cho mình 300k", "me cho 500k"])(
    "%s is money received",
    (s) => expect(parse(s).items).toMatchObject([{ kind: "income", categoryKey: "gift" }]),
  );
  it.each(["cho mẹ 500k", "mẹ cho em đi học hết 50k", "mua quà cho mẹ 200k"])("%s stays an expense", (s) =>
    expect(parse(s).items).toMatchObject([{ kind: "expense" }]),
  );
});

describe("ambiguous sentences are asked about, never guessed", () => {
  it.each([
    ["rút 500k", /từ ví nào/i],
    ["rút tiền 500k ở atm", /từ ví nào/i],
    ["ăn với bạn hết 300k chia 3", /phần của bạn/i],
    ["đi ăn 400k chia đôi", /phần của bạn/i],
    ["cho bạn vay 500k", /vay|mượn/i],
    ["mượn bạn 200k", /vay|mượn/i],
    ["cho ban muon 200k", /vay|mượn/i],
  ])("%s", (text, question) => {
    const r = parse(text);
    expect(r.items).toEqual([]);
    expect(r.questions.join()).toMatch(question);
  });
  it("still records the clear part of a message", () => {
    const r = parse("cà phê 25k, rút 500k");
    expect(r.items).toMatchObject([{ amount: 25_000 }]);
    expect(r.questions).toHaveLength(1);
  });
  it("a full withdrawal sentence is a transfer", () =>
    expect(parse("rút 500k từ ngân hàng sang tiền mặt").items).toMatchObject([{ kind: "transfer" }]));
});

describe("when AI is asked", () => {
  it.each([
    "mua áo hai trăm nghìn",
    "đổ xăng năm chục",
    "ăn sáng ba mươi lăm ngàn",
    "ăn với bạn hết 300k chia 3",
    "mua 2 áo mỗi cái 100k tổng 200k",
    "gấu bông 200k",
    "ăn sáng 30k ck",
    "đổ xăng 50k vcb",
    "chuyển cho mẹ 1tr",
    "Lan gửi 500k",
  ])("calls AI for: %s", (s) => expect(parse(s).complex).toBe(true));
  it.each([
    "cà phê 25k",
    "mẹ cho 500k",
    "tiền điện tháng này 350",
    "hôm nay trời đẹp quá đi thôi bạn ơi",
    "rút 500k",
    "cho bạn vay 500k",
    "ăn phở",
    "ăn sáng 30k tiền mặt",
    "cà phê 25k bằng ngân hàng",
    "mẹ chuyển lại 1tr",
    "lương 15tr",
  ])("does not call AI for: %s", (s) => expect(parse(s).complex).toBe(false));

  const aiEnv = (t: ReturnType<typeof makeEnv>) => ({
    ...t.env,
    AI_ENABLED: "true",
    GEMINI_API_KEY: "fake",
    GEMINI_MODEL: "configured-model",
  });
  const reply = (items: unknown[]) =>
    vi.fn(async () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ items }) }] } }] }));
  const log = createLogger("error");

  it("understands written-out numbers through AI, still as a proposal", async () => {
    const t = makeEnv();
    const a = await makeUser(t.db);
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    const fetchFn = reply([{ kind: "expense", amount: 200_000, title: "Mua áo", categoryKey: "shopping" }]);
    const r = await intake(t.db, aiEnv(t), log, a.user, "mua áo hai trăm nghìn", "bot", { fetchFn: fetchFn as never });
    expect(r).toMatchObject({ usedAi: true, problems: [], proposals: [{ amount: 200_000, categoryName: "Mua sắm" }] });
    expect((await t.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM transactions"))!.n).toBe(0);
  });
  it("after an explicit Chi/Thu with a clear amount, only the category is open: no AI call", async () => {
    const t = makeEnv();
    const a = await makeUser(t.db);
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    const fetchFn = reply([]);
    const r = await intake(
      t.db,
      aiEnv(t),
      log,
      a.user,
      "45k",
      "bot",
      { fetchFn: fetchFn as never, autoSave: true },
      "expense",
    );
    expect(fetchFn).not.toHaveBeenCalled();
    expect(r.saved).toMatchObject([{ type: "expense", amount: 45_000 }]);
  });
  it("without AI it asks the question instead", async () => {
    const t = makeEnv();
    const a = await makeUser(t.db);
    const r = await intake(t.db, t.env, log, a.user, "ăn hết 300k chia 3", "bot");
    expect(r.pendingId).toBeNull();
    expect(r.problems.join()).toMatch(/phần của bạn/i);
  });
  it("keeps clear items from the rules when AI fails on the rest", async () => {
    const t = makeEnv();
    const a = await makeUser(t.db);
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    const r = await intake(t.db, aiEnv(t), log, a.user, "cà phê 25k, mua áo hai trăm nghìn", "bot", {
      fetchFn: reply([]) as never,
      sleep: async () => {},
    });
    expect(r.proposals).toMatchObject([{ amount: 25_000 }]);
    expect(r.problems.join()).toMatch(/hai trăm/);
  });
  it("asks the AI about an unknown item and gives it the user's wallet names", async () => {
    const t = makeEnv();
    const a = await makeUser(t.db);
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    const fetchFn = reply([
      { kind: "expense", amount: 200_000, title: "Mua gấu bông", categoryKey: "shopping", walletHint: "Ngân hàng" },
    ]);
    const r = await intake(t.db, aiEnv(t), log, a.user, "gấu bông 200k ck", "bot", {
      fetchFn: fetchFn as never,
    });
    expect(r).toMatchObject({
      usedAi: true,
      proposals: [{ categoryName: "Mua sắm", walletName: "Ngân hàng" }],
    });
    const body = JSON.parse((fetchFn.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body.systemInstruction.parts[0].text).toContain('"Tiền mặt", "Ngân hàng"');
  });
  it("keeps the rules' answer when the AI is off or unavailable", async () => {
    const t = makeEnv();
    const a = await makeUser(t.db);
    const off = await intake(t.db, t.env, log, a.user, "gấu bông 200k", "bot");
    expect(off).toMatchObject({ usedAi: false, problems: [], proposals: [{ categoryName: "Khác" }] });
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    const down = await intake(t.db, aiEnv(t), log, a.user, "gấu bông 200k", "bot", {
      fetchFn: (async () => new Response("{}", { status: 500 })) as never,
      sleep: async () => {},
    });
    expect(down.proposals).toMatchObject([{ categoryName: "Khác" }]);
    expect(down.problems.join()).toMatch(/AI tạm thời/);
  });
  it("sends a request that limits thinking and output, with the key only in a header", async () => {
    const t = makeEnv();
    const a = await makeUser(t.db);
    await t.db.run("UPDATE user_settings SET ai_enabled = 1");
    const fetchFn = reply([]);
    await intake(t.db, aiEnv(t), log, a.user, "mua áo hai trăm nghìn", "bot", {
      fetchFn: fetchFn as never,
      sleep: async () => {},
    });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, { headers: Record<string, string>; body: string }];
    expect(url).not.toContain("fake");
    expect(init.headers["x-goog-api-key"]).toBe("fake");
    expect(JSON.parse(init.body).generationConfig.maxOutputTokens).toBeGreaterThanOrEqual(1000);
  });
});

describe("câu bắt đầu bằng “thu”", () => {
  const first = (s: string) => parseTransactionText(s, "2026-11-30").items[0];

  it.each([
    "thu 4tr500 tiền ngoại cho ngày 1/11",
    "Thu tiền nhà 2tr",
    "thu tien ngoai cho 4tr500",
    "hôm qua thu nợ 300k",
  ])("%s là khoản thu", (s) => expect(first(s)?.kind).toBe("income"));
  it("nhận ra tiền người thân cho", () => {
    expect(first("thu 4tr500 tiền ngoại cho ngày 1/11")).toMatchObject({
      amount: 4_500_000,
      categoryKey: "gift",
      date: "2026-11-01",
    });
    expect(first("nội cho 200k")).toMatchObject({ kind: "income", categoryKey: "gift" });
  });
  it.each([
    "thu cung an 200k",
    "thú cưng 200k",
    "mua thức ăn 50k",
    "thuê nhà 3tr",
    "thử món mới 80k",
    "cho ngoại 500k",
  ])("%s vẫn là khoản chi", (s) => expect(first(s)?.kind).toBe("expense"));
});

describe("người khác chuyển tiền cho mình", () => {
  const first = (s: string) => parseTransactionText(s, "2026-11-30").items[0];

  it.each([
    "14/11 mẹ chuyển lại 1tr",
    "mẹ chuyển 1tr",
    "ba gửi mình 500k",
    "bạn trả lại 200k",
    "sếp ck cho em 2tr",
    "me chuyen lai 1tr",
    "ngoại đưa cho con 300k",
  ])("%s là khoản thu", (s) => expect(first(s)?.kind).toBe("income"));
  it.each([
    "chuyển cho mẹ 1tr",
    "gửi mẹ 500k",
    "trả bạn 200k",
    "mẹ chuyển lại cho bà 1tr",
    "bạn gửi xe 5k",
    "chi cho con 500k",
    "chi chuyển 1tr",
    "chi chuyen 1tr",
  ])("%s vẫn là khoản chi", (s) => expect(first(s)?.kind).toBe("expense"));
  it("bỏ ngày ở đầu câu khỏi tiêu đề", () => {
    expect(first("14/11 mẹ chuyển lại 1tr")).toMatchObject({ title: "Mẹ chuyển lại", date: "2026-11-14" });
  });
});

describe("tên ví viết thẳng trong câu", () => {
  const first = (s: string) => parseTransactionText(s, "2026-12-02").items[0];

  it.each([
    ["ăn sáng 30k tiền mặt", "tien mat", "Ăn sáng"],
    ["tiền mặt ăn sáng 30k", "tien mat", "Ăn sáng"],
    ["Ăn sáng 30k Tiền Mặt", "tien mat", "Ăn sáng"],
    ["cà phê 25k bank", "bank", "Cà phê"],
    ["cà phê 25k banking", "banking", "Cà phê"],
    ["đi chợ 200k chuyển khoản", "chuyen khoan", "Đi chợ"],
    ["ăn sáng 30k momo", "momo", "Ăn sáng"],
    ["an sang 30k tien mat", "tien mat", "An sang"],
  ])("%s → ví %s", (text, hint, title) => {
    expect(first(text)).toMatchObject({ walletHint: hint, title });
  });
  it("giữ nguyên các cách viết cũ", () => {
    expect(first("ăn sáng 30k bằng tiền mặt")).toMatchObject({ walletHint: "tien mat", title: "Ăn sáng" });
    expect(first("đổ xăng 50k qua vcb")).toMatchObject({ walletHint: "vcb" });
  });
  it("không đoán ví từ những từ thường gặp", () => {
    expect(first("mua thẻ cào 50k")?.walletHint).toBeNull();
    expect(first("phí ngân hàng 10k")).toMatchObject({ title: "Phí ngân hàng", walletHint: "ngan hang" });
    expect(first("ăn sáng 30k ngân hàng")).toMatchObject({ title: "Ăn sáng", walletHint: "ngan hang" });
    expect(first("ăn sáng 30k")?.walletHint).toBeNull();
  });
  it("hỏi lại khi câu nhắc hai ví", () => {
    const r = parseTransactionText("nộp tiền mặt vào ngân hàng 1tr", "2026-12-02");
    expect(r.items).toHaveLength(0);
    expect(r.questions[0]).toContain("hai ví");
  });
  it("thu nhập cũng chọn đúng ví", () => {
    expect(first("lương 15tr ngân hàng")).toMatchObject({ kind: "income", walletHint: "ngan hang" });
  });
});

describe("several entries without commas, selling, and common places", () => {
  it("splits amounts that each close their own words", () => {
    expect(parse("ăn sáng 30k ăn trưa 50k").items).toMatchObject([
      { kind: "expense", amount: 30_000, title: "Ăn sáng", categoryKey: "food_dining" },
      { kind: "expense", amount: 50_000, title: "Ăn trưa", categoryKey: "food_dining" },
    ]);
    expect(parse("hôm qua lương 15tr thưởng 2tr").items).toMatchObject([
      { kind: "income", amount: 15_000_000, categoryKey: "salary", date: "2026-11-25" },
      { kind: "income", amount: 2_000_000, categoryKey: "bonus", date: "2026-11-25" },
    ]);
  });

  it("keeps a sentence whole when the amounts do not close their own words", () => {
    expect(parse("30k ăn sáng 50k ăn trưa").items).toEqual([]);
    expect(parse("cafe 2 ly 50k").items).toMatchObject([{ amount: 50_000, title: "Cafe 2 ly" }]);
  });

  it.each(["bán đồ cũ 300k", "ban do cu 300k", "thanh lý tủ lạnh 2tr"])("%s is money received", (s) =>
    expect(parse(s).items).toMatchObject([{ kind: "income", categoryKey: "other_income" }]),
  );
  it.each(["ăn với bạn 200k", "an voi ban 200k", "mua bánh 30k"])("%s stays an expense", (s) =>
    expect(parse(s).items).toMatchObject([{ kind: "expense" }]),
  );

  it.each([
    ["đi chợ 200k", "food_groceries"],
    ["highlands 45k", "food_drinks"],
    ["xanh sm 60k", "transport_ride"],
    ["đi chơi 1tr2", "entertainment"],
    ["tiền trọ 3tr", "housing_rent"],
    ["tiền nước 120k", "bills_water"],
  ])("%s is filed under %s without asking the AI", (text, key) => {
    const r = parse(text);
    expect(r.items).toMatchObject([{ kind: "expense", categoryKey: key }]);
    expect(r.complex).toBe(false);
  });
});
