import { formatVnd, parseAmount } from "@finance/shared";
import { Input } from "./ui";

/** Accepts "25k", "1tr5", "250.000". Shows the interpreted value so nothing is guessed silently. */
export function MoneyInput({
  value,
  onChange,
  allowNegative,
  ...rest
}: {
  value: string;
  onChange: (v: string) => void;
  allowNegative?: boolean;
  required?: boolean;
  autoFocus?: boolean;
}) {
  const n = readMoney(value, allowNegative);
  return (
    <>
      <Input
        {...rest}
        inputMode="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="vd: 45k, 1tr5, 250.000"
      />
      <span className={`block min-h-4 text-xs ${value && n === null ? "text-expense" : "text-muted"}`}>
        {value ? (n === null ? "Số tiền chưa rõ" : formatVnd(n)) : ""}
      </span>
    </>
  );
}

export function readMoney(value: string, allowNegative = false): number | null {
  const v = value.trim();
  const neg = allowNegative && v.startsWith("-");
  const body = neg ? v.slice(1) : v;
  if (body === "0") return 0;
  const n = parseAmount(body);
  return n === null ? null : neg ? -n : n;
}
