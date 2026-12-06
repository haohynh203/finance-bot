/** All money is an integer number of the currency's minor unit (VND has none, so 1 = 1đ). */

export function formatVnd(amount: number, opts: { sign?: boolean } = {}): string {
  const abs = Math.abs(amount);
  const body = abs.toLocaleString("vi-VN") + " ₫";
  if (amount < 0) return "-" + body;
  return opts.sign && amount > 0 ? "+" + body : body;
}

export function formatCompactVnd(amount: number): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}${trim(abs / 1_000_000_000)} tỷ`;
  if (abs >= 1_000_000) return `${sign}${trim(abs / 1_000_000)}tr`;
  if (abs >= 1_000) return `${sign}${trim(abs / 1_000)}k`;
  return `${sign}${abs}`;
}

function trim(n: number): string {
  return (Math.round(n * 10) / 10).toString().replace(".", ",");
}

export function isSafeMoney(n: number): boolean {
  return Number.isSafeInteger(n) && Math.abs(n) <= 1_000_000_000_000_000;
}

const UNIT: Record<string, number> = {
  k: 1_000,
  nghin: 1_000,
  ngan: 1_000,
  ng: 1_000,
  nghìn: 1_000,
  ngàn: 1_000,
  tr: 1_000_000,
  trieu: 1_000_000,
  triệu: 1_000_000,
  cu: 1_000_000,
  củ: 1_000_000,
  ty: 1_000_000_000,
  tỷ: 1_000_000_000,
  tỉ: 1_000_000_000,
};

/** Decimal string → integer scaled by unit, without floating point. "1.5" * 1e6 → 1500000 */
function scale(numStr: string, unit: number): number | null {
  const [intPart, fracPart = ""] = numStr.split(".");
  if (!intPart || !/^\d+$/.test(intPart) || !/^\d*$/.test(fracPart)) return null;
  const digits = BigInt(intPart + fracPart);
  const div = 10n ** BigInt(fracPart.length);
  const total = digits * BigInt(unit);
  if (total % div !== 0n) return null;
  const v = Number(total / div);
  return isSafeMoney(v) ? v : null;
}

/** Normalize thousand separators. "250.000" → "250000", "1,5" → "1.5", "50,000" → "50000". */
function normalizeNumber(raw: string): string | null {
  if (/^\d{1,3}([.,]\d{3})+$/.test(raw)) return raw.replace(/[.,]/g, "");
  if (/^\d+[.,]\d+$/.test(raw)) return raw.replace(",", ".");
  if (/^\d+$/.test(raw)) return raw;
  return null;
}

export interface AmountMatch {
  amount: number;
  index: number;
  length: number;
  explicitUnit: boolean;
}

const U_SMALL = "k|nghìn|nghin|ngàn|ngan";
const U_BIG = "tr|triệu|trieu|củ|cu|tỷ|tỉ|ty";
const U_CUR = "đ|d|vnd|vnđ|₫|dong|đồng";
const END = "(?![\\p{L}\\d])";
// "1 triệu 500 nghìn", "2tr 300k"
const COMPOUND_RE = new RegExp(`(\\d[\\d.,]*)\\s*(${U_BIG})\\s*(\\d{1,3})\\s*(${U_SMALL})${END}`, "giu");
// "1tr5", "2tr25", "1 triệu 2"
const SHORT_TAIL_RE = new RegExp(`(\\d+)\\s*(${U_BIG})\\s?(\\d{1,3})${END}`, "giu");
const SIMPLE_RE = new RegExp(`(\\d[\\d.,]*\\d|\\d)\\s*(${U_SMALL}|${U_BIG}|${U_CUR})?${END}`, "giu");

/** Find all amounts in text. Ambiguous small bare numbers are rejected (never guess). */
export function findAmounts(input: string): AmountMatch[] {
  const text = input.toLowerCase();
  const out: AmountMatch[] = [];
  const taken: Array<[number, number]> = [];
  const free = (a: number, b: number) => taken.every(([x, y]) => b <= x || a >= y);
  const push = (m: AmountMatch) => {
    out.push(m);
    taken.push([m.index, m.index + m.length]);
  };

  for (const m of text.matchAll(COMPOUND_RE)) {
    const n = normalizeNumber(m[1]!);
    if (n === null) continue;
    const big = scale(n, UNIT[m[2]!]!);
    const small = scale(m[3]!, UNIT[m[4]!]!);
    if (big === null || small === null || small >= UNIT[m[2]!]!) continue;
    push({ amount: big + small, index: m.index!, length: m[0].length, explicitUnit: true });
  }
  for (const m of text.matchAll(SHORT_TAIL_RE)) {
    if (!free(m.index!, m.index! + m[0].length)) continue;
    const v = scale(`${m[1]}.${m[3]}`, UNIT[m[2]!]!);
    if (v === null) continue;
    push({ amount: v, index: m.index!, length: m[0].length, explicitUnit: true });
  }
  for (const m of text.matchAll(SIMPLE_RE)) {
    if (!free(m.index!, m.index! + m[0].length)) continue;
    // reject numbers that are part of dates like 12/05 or times 10:30
    const before = text[m.index! - 1];
    const after = text[m.index! + m[0].length];
    if (before === "/" || after === "/" || before === ":" || after === ":") continue;
    const n = normalizeNumber(m[1]!);
    if (n === null) continue;
    const unitKey = m[2];
    const isCur = !!unitKey && U_CUR.split("|").includes(unitKey);
    const unit = unitKey && !isCur ? UNIT[unitKey] : 1;
    if (unit === undefined) continue;
    const v = scale(n, unit);
    if (v === null || v <= 0) continue;
    if (!unitKey && v < 1000) continue;
    push({ amount: v, index: m.index!, length: m[0].length, explicitUnit: !!unitKey });
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Parse a single amount string entered in a form/bot step. Returns null when ambiguous. */
export function parseAmount(input: string): number | null {
  const text = input.trim().toLowerCase();
  const found = findAmounts(text);
  if (found.length !== 1) return null;
  const f = found[0]!;
  const rest = (text.slice(0, f.index) + text.slice(f.index + f.length)).replace(/[\s₫đ]/g, "");
  return rest === "" ? f.amount : null;
}
