import { describe, expect, it } from "vitest";
import { looksLikeOtp, looksPromotional, parseBankNotification } from "../packages/shared/src";

// These samples are MADE UP in common Vietnamese bank/e-wallet styles; real notifications are still unseen.
describe("đọc thông báo ngân hàng", () => {
  it.each([
    [
      "TK 0123456789|GD: -45,000VND 02/12/26 08:15|SD: 1,234,567VND|ND: CAFE HIGHLANDS",
      "expense",
      45_000,
      "Cafe highlands",
    ],
    ["TK 0123456789 GD: +15,000,000 VND ND: LUONG THANG 11 SD: 20,000,000 VND", "income", 15_000_000, "Luong thang 11"],
    ["Bạn đã nhận 500.000đ từ NGUYEN VAN A. Nội dung: me chuyen lai", "income", 500_000, "Me chuyen lai"],
    ["Thanh toán thành công 30.000đ cho Highlands Coffee", "expense", 30_000, "Thanh toán"],
    ["Số dư tài khoản giảm 120,000 VND. Nội dung: Grab", "expense", 120_000, "Grab"],
    ["Ghi có 2.000.000 VND, Số dư: 5.000.000 VND", "income", 2_000_000, "Nhận tiền"],
  ])("%s", (text, kind, amount, title) => {
    expect(parseBankNotification(text)).toMatchObject({ kind, amount, title });
  });

  it("không lấy số dư hay số tài khoản làm số tiền", () => {
    const r = parseBankNotification("TK 0123456789 GD: -45,000VND SD: 9,999,999VND");
    expect(r.amount).toBe(45_000);
  });
  it("không đoán khi mơ hồ", () => {
    expect(parseBankNotification("Giao dịch 50,000 VND và 70,000 VND")).toMatchObject({ amount: null });
    expect(parseBankNotification("Vietcombank: bạn có thông báo mới")).toMatchObject({ kind: null, amount: null });
    expect(parseBankNotification("Bạn đã nhận và thanh toán 50,000 VND").kind).toBeNull();
    expect(parseBankNotification("+50,000 VND thanh toán").kind).toBeNull();
    expect(parseBankNotification("Chuyển khoản 50,000 VND").kind).toBeNull();
  });
  it("nhận ra mã OTP", () => {
    expect(looksLikeOtp("Ma OTP cua ban la 123456")).toBe(true);
    expect(looksLikeOtp("Mã xác thực: 998877")).toBe(true);
    expect(looksLikeOtp("GD: -45,000VND ND: CAFE")).toBe(false);
  });
  it("chữ trong phần nội dung không đổi hướng tiền", () => {
    expect(parseBankNotification("GD: -50,000VND ND: Nap tien vao vi MOMO")).toMatchObject({ kind: "expense" });
    expect(parseBankNotification("GD: +50,000VND ND: thanh toan tien nha")).toMatchObject({ kind: "income" });
  });
  it("lấy danh mục từ nội dung", () => {
    expect(parseBankNotification("GD: -45,000VND ND: an trua com tam")).toMatchObject({ categoryKey: "food_dining" });
  });
});

describe("nhận ra quảng cáo của app ngân hàng", () => {
  const ads = [
    "🎁 Nhận quà 100K điểm Starpoint khi giao dịch chuyển khoản và mở sổ Tiết kiệm số trên App MBBank 👉 Mở App giao dịch ngay!",
    "Đặt vé tàu, xe dịp cuối năm – Ưu đãi giảm tới 100.000 VND. Khách hàng mới: Giảm 5% tối đa 50.000 VND",
  ];
  it.each(ads)("quảng cáo: %s", (text) => {
    expect(looksPromotional(text)).toBe(true);
    expect(parseBankNotification(text).kind).toBeNull();
  });
  it("giao dịch thật không bị coi là quảng cáo, kể cả khi lời nhắn có chữ “quà tặng”", () => {
    const real = "TK 0123|GD: -50,000VND|SD: 1,000,000VND|ND: mua qua tang sinh nhat";
    expect(looksPromotional(real)).toBe(false);
    expect(parseBankNotification(real).kind).toBe("expense");
  });
});
