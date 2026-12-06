import { useSearchParams } from "react-router-dom";
import { Input, Select } from "../components/ui";

const OPTIONS = [
  ["today", "Hôm nay"],
  ["week", "Tuần này"],
  ["month", "Tháng này"],
  ["last_month", "Tháng trước"],
  ["year", "Năm nay"],
  ["custom", "Tùy chỉnh"],
] as const;

/** The time filter lives in the URL so the header control drives Overview and Reports. */
export function usePeriodQuery() {
  const [sp] = useSearchParams();
  const period = sp.get("period") ?? "month";
  if (period !== "custom") return `period=${encodeURIComponent(period)}`;
  const from = sp.get("from"),
    to = sp.get("to");
  return from && to && from <= to ? `period=custom&from=${from}&to=${to}` : "period=month";
}

export function PeriodPicker() {
  const [sp, setSp] = useSearchParams();
  const period = sp.get("period") ?? "month";
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    n.set(k, v);
    setSp(n, { replace: true });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Bộ lọc thời gian"
        className="!w-auto"
        value={period}
        onChange={(e) => set("period", e.target.value)}
      >
        {OPTIONS.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
      {period === "custom" && (
        <div className="grid w-full grid-cols-1 gap-2 min-[420px]:grid-cols-2 sm:flex sm:w-auto">
          <Input
            aria-label="Từ ngày"
            type="date"
            className="sm:!w-auto"
            value={sp.get("from") ?? ""}
            onChange={(e) => set("from", e.target.value)}
          />
          <Input
            aria-label="Đến ngày"
            type="date"
            className="sm:!w-auto"
            value={sp.get("to") ?? ""}
            onChange={(e) => set("to", e.target.value)}
          />
        </div>
      )}
    </div>
  );
}
