import { describe, expect, it } from "vitest";
import { parseDebtText, personKey } from "../packages/shared/src";

const T = "2026-12-02";
const p = (s: string) => parseDebtText(s, T);

describe("đọc câu về nợ", () => {
  it.each([
    ["cho Nam mượn 500k", "lend", "Nam", 500_000],
    ["Nam mượn 500k", "lend", "Nam", 500_000],
    ["cho chị Lan vay 2tr", "lend", "Chị Lan", 2_000_000],
    ["mượn Hùng 2tr", "borrow", "Hùng", 2_000_000],
    ["vay mẹ 1tr", "borrow", "Mẹ", 1_000_000],
    ["mình mượn của Hùng 300k", "borrow", "Hùng", 300_000],
    ["Nam trả 200k", "repay_in", "Nam", 200_000],
    ["Nam đã trả lại 200k", "repay_in", "Nam", 200_000],
    ["trả Hùng 1tr", "repay_out", "Hùng", 1_000_000],
    ["trả nợ Hùng 1tr", "repay_out", "Hùng", 1_000_000],
  ])("%s", (text, action, person, amount) => {
    expect(p(text)).toMatchObject({ action, person, amount });
  });

  it("đọc hạn trả và ví", () => {
    expect(p("mượn Hùng 2tr hạn 15/12")).toMatchObject({ person: "Hùng", dueDate: "2026-12-15" });
    expect(p("cho Nam mượn 500k hạn 5/1")).toMatchObject({ dueDate: "2027-01-05" });
    expect(p("cho Nam mượn 500k tiền mặt")).toMatchObject({ person: "Nam", walletHint: "tien mat" });
    expect(p("Nam trả 200k chuyển khoản")).toMatchObject({ person: "Nam", walletHint: "bank" });
  });

  it.each(["cà phê 25k", "mẹ cho 500k", "cho Nam 500k", "ăn trưa 25k và trà 10k", "lương 15tr", "mượn 500k"])(
    "không phải câu nợ: %s",
    (text) => expect(p(text)).toBeNull(),
  );

  it("“trả tiền nhà” chỉ là ứng viên, bên dùng phải tìm thấy khoản nợ với người đó", () => {
    // parsed as a candidate; the bot ignores it unless "tiền nhà" is someone with an open debt
    const r = p("trả tiền nhà 3tr");
    expect(r === null || r.action === "repay_out").toBe(true);
  });

  it("so tên không phân biệt dấu và hoa thường", () => {
    expect(personKey("Hùng")).toBe(personKey("hung"));
    expect(personKey("CHỊ  Lan")).toBe(personKey("chị lan"));
  });
});
