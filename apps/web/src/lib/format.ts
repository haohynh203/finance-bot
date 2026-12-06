import { startOfLocalDay, toLocalDate } from "@finance/shared";

export const formatDate = (d: string) => d.split("-").reverse().join("/");

/** Keep the original time of day when the date is unchanged; otherwise use local noon. */
export function dateToTs(date: string, tz: string, original?: number): number {
  const base = original ?? Date.now();
  return toLocalDate(base, tz) === date ? base : startOfLocalDay(date, tz) + 12 * 3600_000;
}

export const TYPE_LABEL = {
  income: "Thu nhập",
  expense: "Chi tiêu",
  transfer: "Chuyển tiền",
  adjustment: "Điều chỉnh",
  refund: "Hoàn tiền",
} as const;
