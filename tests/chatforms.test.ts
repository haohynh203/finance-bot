import { describe, expect, it } from "vitest";
import { parseGoalDeposit, parseGoalText, parseSubText } from "../packages/shared/src";

const T = "2026-12-02";

describe("/goal", () => {
  it("tạo mục tiêu", () => {
    expect(parseGoalText("mua laptop 15tr", T)).toEqual({ name: "Mua laptop", amount: 15_000_000, deadline: null });
    expect(parseGoalText("Du lịch Đà Lạt 8tr hạn 31/3", T)).toEqual({
      name: "Du lịch Đà Lạt",
      amount: 8_000_000,
      deadline: "2027-03-31",
    });
    expect(parseGoalText("laptop", T)).toBeNull();
    expect(parseGoalText("15tr", T)).toBeNull();
  });
  it("nạp hoặc rút tiền mục tiêu", () => {
    expect(parseGoalDeposit("nạp 500k laptop")).toEqual({ amount: 500_000, direction: "deposit", goal: "Laptop" });
    expect(parseGoalDeposit("+200k")).toEqual({ amount: 200_000, direction: "deposit", goal: "" });
    expect(parseGoalDeposit("rút 1tr du lịch")).toEqual({ amount: 1_000_000, direction: "withdraw", goal: "Du lịch" });
    expect(parseGoalDeposit("mua laptop 15tr")).toBeNull();
  });
});

describe("/sub", () => {
  it.each([
    ["Netflix 260k ngày 5", { name: "Netflix", amount: 260_000, cycle: "monthly", nextDueDate: "2026-12-05" }],
    ["tiền trọ 3tr ngày 1 hằng tháng", { name: "Tiền trọ", cycle: "monthly", nextDueDate: "2027-01-01" }],
    ["4G 90k ngày 31", { name: "4G", nextDueDate: "2026-12-31" }],
    ["tên miền 300k ngày 15/8", { name: "Tên miền", cycle: "yearly", nextDueDate: "2027-08-15" }],
    ["gym 500k hằng quý ngày 2", { cycle: "quarterly", nextDueDate: "2026-12-02" }],
    ["Spotify 59k ngày 5 tự ghi", { name: "Spotify", autoRecord: true }],
  ])("%s", (text, expected) => {
    expect(parseSubText(text, T)).toMatchObject(expected);
  });
  it("không có ngày thì đoán một kỳ sau và báo là đoán", () => {
    expect(parseSubText("iCloud 45k", T)).toMatchObject({ nextDueDate: "2027-01-02", guessedDate: true });
  });
  it("ngày 31 ở tháng ngắn thành ngày cuối tháng", () => {
    expect(parseSubText("4G 90k ngày 31", "2027-02-10")).toMatchObject({ nextDueDate: "2027-02-28" });
  });
  it("thiếu tên hoặc số tiền thì không đoán", () => {
    expect(parseSubText("260k ngày 5", T)).toBeNull();
    expect(parseSubText("Netflix ngày 5", T)).toBeNull();
  });
});
