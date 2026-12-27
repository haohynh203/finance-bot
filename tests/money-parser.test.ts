import { describe, expect, it } from "vitest";
import {
  findAmounts,
  parseAmount,
  parseTransactionText,
  periodRange,
  startOfLocalDay,
  toLocalDate,
} from "../packages/shared/src";

const TODAY = "2026-11-26";

describe("Vietnamese money formats", () => {
  it.each([
    ["25k", 25_000],
    ["250k", 250_000],
    ["1tr", 1_000_000],
    ["1.5tr", 1_500_000],
    ["1,5tr", 1_500_000],
    ["1tr5", 1_500_000],
    ["2tr25", 2_250_000],
    ["1 triệu 500 nghìn", 1_500_000],
    ["35 nghìn", 35_000],
    ["8 triệu", 8_000_000],
    ["250.000đ", 250_000],
    ["1.250.000", 1_250_000],
    ["50,000 vnd", 50_000],
    ["1,15tr", 1_150_000],
    ["2 tỷ", 2_000_000_000],
    ["120000", 120_000],
  ])("parses %s", (input, expected) => expect(parseAmount(input)).toBe(expected));

  it.each(["25", "abc", "", "25k 30k", "một ít tiền", "0k"])("refuses to guess %j", (input) =>
    expect(parseAmount(input)).toBeNull(),
  );

  it("keeps two separate amounts separate", () => {
    expect(findAmounts("phở 45k, cà phê 30k").map((a) => a.amount)).toEqual([45_000, 30_000]);
  });
});

describe("natural language parser", () => {
  const one = (s: string) => parseTransactionText(s, TODAY).items;

  it.each([
    ["Cà phê 25k", "expense", 25_000, "food_drinks"],
    ["Ăn sáng 35 nghìn", "expense", 35_000, "food_dining"],
    ["Nhận lương 8 triệu", "income", 8_000_000, "salary"],
    ["Mua domain 250.000đ", "expense", 250_000, "domain"],
    ["coffee 3k", "expense", 3_000, "food_drinks"],
  ])("%s", (text, kind, amount, categoryKey) => expect(one(text)).toMatchObject([{ kind, amount, categoryKey }]));

  it("detects the wallet hint", () =>
    expect(one("Đổ xăng 50k bằng tiền mặt")).toMatchObject([
      { amount: 50_000, categoryKey: "transport_fuel", walletHint: "tien mat", title: "Đổ xăng" },
    ]));

  it("handles several transactions in one message, sharing the relative date", () => {
    expect(one("Hôm qua ăn phở 45k và uống cà phê 30k")).toMatchObject([
      { amount: 45_000, date: "2026-11-25" },
      { amount: 30_000, date: "2026-11-25" },
    ]);
  });

  it("parses transfers", () =>
    expect(one("Chuyển 500k từ ngân hàng sang tiền mặt")).toMatchObject([
      { kind: "transfer", amount: 500_000, walletHint: "ngan hang", toWalletHint: "tien mat" },
    ]));

  it("never invents a missing amount", () => {
    const r = parseTransactionText("ăn phở", TODAY);
    expect(r.items).toEqual([]);
    expect(r.unresolved).toHaveLength(1);
  });
});

describe("timezones", () => {
  const tz = "Asia/Ho_Chi_Minh";
  it("converts UTC to the Vietnamese local day", () => {
    expect(toLocalDate(Date.parse("2026-11-30T18:30:00Z"), tz)).toBe("2026-12-01");
    expect(startOfLocalDay("2026-12-01", tz)).toBe(Date.parse("2026-11-30T17:00:00Z"));
  });
  it("builds week (Monday-first) and month ranges", () => {
    const now = Date.parse("2026-11-26T05:00:00Z");
    expect(periodRange("week", now, tz)).toMatchObject({ from: "2026-11-23", to: "2026-11-29" });
    expect(periodRange("last_month", now, tz)).toMatchObject({ from: "2026-10-01", to: "2026-10-31" });
  });
});
