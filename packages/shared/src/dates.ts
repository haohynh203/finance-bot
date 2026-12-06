/** Timezone helpers. Timestamps are epoch ms (UTC); "local dates" are YYYY-MM-DD strings in the user's zone. */

export const DEFAULT_TZ = "Asia/Ho_Chi_Minh";

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localParts(ts: number, tz = DEFAULT_TZ): LocalParts {
  const p: Record<string, string> = {};
  for (const part of fmt(tz).formatToParts(new Date(ts))) p[part.type] = part.value;
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    weekday: WD[p.weekday!] ?? 0,
  };
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

export function toLocalDate(ts: number, tz = DEFAULT_TZ): string {
  const p = localParts(ts, tz);
  return ymd(p.year, p.month, p.day);
}

export function isRealDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return t.toISOString().slice(0, 10) === s;
}

export function parseYmd(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = s.split("-").map(Number);
  return { y: y!, m: m!, d: d! };
}

/** Epoch ms of local midnight for a YYYY-MM-DD in tz. */
export function startOfLocalDay(date: string, tz = DEFAULT_TZ): number {
  const { y, m, d } = parseYmd(date);
  const guess = Date.UTC(y, m - 1, d);
  // offset = local - utc at that instant; iterate twice for DST edges
  let ts = guess;
  for (let i = 0; i < 2; i++) {
    const p = localParts(ts, tz);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    ts = guess - (asUtc - ts);
  }
  return ts;
}

export function addDays(date: string, n: number): string {
  const { y, m, d } = parseYmd(date);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function addMonths(date: string, n: number): string {
  const { y, m, d } = parseYmd(date);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return ymd(first.getUTCFullYear(), first.getUTCMonth() + 1, Math.min(d, last));
}

export function diffDays(a: string, b: string): number {
  const pa = parseYmd(a),
    pb = parseYmd(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86_400_000);
}

export function weekdayOf(date: string): number {
  const { y, m, d } = parseYmd(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export const PERIODS = ["today", "week", "month", "last_month", "year", "custom"] as const;
export type Period = (typeof PERIODS)[number];

export interface DateRange {
  from: string;
  to: string;
  start: number;
  end: number;
}

/** Inclusive local dates [from, to] → half-open timestamp range [start, end). */
export function rangeFromDates(from: string, to: string, tz = DEFAULT_TZ): DateRange {
  return { from, to, start: startOfLocalDay(from, tz), end: startOfLocalDay(addDays(to, 1), tz) };
}

export function periodRange(
  period: Period,
  now: number,
  tz = DEFAULT_TZ,
  custom?: { from: string; to: string },
): DateRange {
  const today = toLocalDate(now, tz);
  const { y, m } = parseYmd(today);
  switch (period) {
    case "today":
      return rangeFromDates(today, today, tz);
    case "week": {
      const wd = weekdayOf(today);
      const monday = addDays(today, -((wd + 6) % 7));
      return rangeFromDates(monday, addDays(monday, 6), tz);
    }
    case "month": {
      const first = ymd(y, m, 1);
      return rangeFromDates(first, addDays(addMonths(first, 1), -1), tz);
    }
    case "last_month": {
      const first = addMonths(ymd(y, m, 1), -1);
      return rangeFromDates(first, addDays(ymd(y, m, 1), -1), tz);
    }
    case "year":
      return rangeFromDates(ymd(y, 1, 1), ymd(y, 12, 31), tz);
    case "custom": {
      if (!custom) throw new Error("custom range requires from/to");
      return rangeFromDates(custom.from, custom.to, tz);
    }
  }
}

/** The range of equal length immediately before r (for period-over-period comparison). */
export function previousRange(r: DateRange, tz = DEFAULT_TZ): DateRange {
  const { d: fd } = parseYmd(r.from);
  const lastOfMonth = addDays(addMonths(r.from.slice(0, 8) + "01", 1), -1);
  if (fd === 1 && r.to === lastOfMonth) {
    const pf = addMonths(r.from, -1);
    return rangeFromDates(pf, addDays(r.from, -1), tz);
  }
  const len = diffDays(r.from, r.to) + 1;
  return rangeFromDates(addDays(r.from, -len), addDays(r.from, -1), tz);
}
