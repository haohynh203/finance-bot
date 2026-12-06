import type { BillingCycle } from "./constants";
import { addMonths } from "./dates";
import { alignedPlain, DUE_RE, dueFrom } from "./debt";
import { findAmounts } from "./money";

/**
 * Short chat forms for things that used to need the Dashboard:
 *   /goal mua laptop 15tr hạn 31/3      → a saving goal
 *   /goal nạp 500k laptop                → put money into a goal
 *   /sub Netflix 260k ngày 5             → a monthly payment, due on the 5th
 *   /sub tên miền 300k hằng năm ngày 15/8 tự ghi
 */

/** Remove the part of `rest` that matched `m` in its aligned plain copy. */
function cut(rest: string, plain: string, m: RegExpMatchArray) {
  const at = m.index!;
  const end = at + m[0].length;
  return { rest: rest.slice(0, at) + rest.slice(end), plain: plain.slice(0, at) + plain.slice(end) };
}

function oneAmount(text: string) {
  const t = text.normalize("NFC").replace(/\s+/g, " ").trim();
  const found = findAmounts(t);
  if (found.length !== 1) return null;
  const a = found[0]!;
  const rest = `${t.slice(0, a.index)} ${t.slice(a.index + a.length)}`.replace(/\s+/g, " ").trim();
  return { amount: a.amount, rest, plain: alignedPlain(rest) };
}

const tidy = (s: string) => {
  const t = s.replace(/\s+/g, " ").replace(/^[\s,.:-]+|[\s,.:-]+$/g, "");
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
};

export interface GoalForm {
  name: string;
  amount: number;
  deadline: string | null;
}

export function parseGoalText(text: string, today: string): GoalForm | null {
  const a = oneAmount(text);
  if (!a) return null;
  let { rest } = a;
  const { plain } = a;
  let deadline: string | null = null;
  const due = plain.match(DUE_RE);
  if (due) {
    deadline = dueFrom(due, today);
    rest = cut(rest, plain, due).rest;
  }
  const name = tidy(rest).slice(0, 60);
  return name ? { name, amount: a.amount, deadline } : null;
}

export interface GoalDepositForm {
  amount: number;
  direction: "deposit" | "withdraw";
  /** Words to find the goal by; empty when there is only one goal. */
  goal: string;
}

const DEPOSIT_RE = /^(?:\+|nap|them|bo vao|gui|cat)(?: vao)?\s*/;
const WITHDRAW_RE = /^(?:-|rut|lay ra)(?: tu)?\s*/;

export function parseGoalDeposit(text: string): GoalDepositForm | null {
  const a = oneAmount(text);
  if (!a) return null;
  const dep = a.plain.match(DEPOSIT_RE);
  const wd = dep ? null : a.plain.match(WITHDRAW_RE);
  const m = dep ?? wd;
  if (!m || !m[0]) return null;
  return { amount: a.amount, direction: dep ? "deposit" : "withdraw", goal: tidy(a.rest.slice(m[0].length)) };
}

export interface SubForm {
  name: string;
  amount: number;
  cycle: BillingCycle;
  nextDueDate: string;
  autoRecord: boolean;
  /** True when no day was given and the first due date was guessed (one cycle from today). */
  guessedDate: boolean;
}

const CYCLES: Array<[RegExp, BillingCycle]> = [
  [/\s*(?:hang|moi) tuan/, "weekly"],
  [/\s*(?:hang|moi) quy/, "quarterly"],
  [/\s*(?:hang|moi) nam/, "yearly"],
  [/\s*(?:hang|moi) thang/, "monthly"],
];
const AUTO_RE = /\s*(?:tu ghi|tu dong(?: ghi)?|auto)(?![a-z])/;
const DAY_RE = /\s*(?:vao )?ngay (\d{1,2})(?:[/-](\d{1,2}))?(?!\d)/;

const pad = (n: number) => String(n).padStart(2, "0");

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Day `day` of month `ym` (YYYY-MM); the 31st becomes the 30th or 28th in shorter months. */
const onDay = (ym: string, day: number) =>
  `${ym}-${pad(Math.min(day, lastDay(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)))))}`;

/** The same day this month if it is still ahead, otherwise one cycle later. */
function nextMonthly(today: string, day: number, stepMonths: number): string {
  const ym = today.slice(0, 7);
  const here = onDay(ym, day);
  return here >= today ? here : onDay(addMonths(`${ym}-01`, stepMonths).slice(0, 7), day);
}

export function parseSubText(text: string, today: string): SubForm | null {
  const a = oneAmount(text);
  if (!a) return null;
  let { rest, plain } = a;
  let cycle: BillingCycle = "monthly";
  let saidCycle = false;
  for (const [re, c] of CYCLES) {
    const m = plain.match(re);
    if (!m) continue;
    cycle = c;
    saidCycle = true;
    ({ rest, plain } = cut(rest, plain, m));
    break;
  }
  const auto = plain.match(AUTO_RE);
  if (auto) ({ rest, plain } = cut(rest, plain, auto));
  let nextDueDate: string | null = null;
  const day = plain.match(DAY_RE);
  if (day) {
    const d = Number(day[1]);
    const mo = day[2] ? Number(day[2]) : null;
    if (d < 1 || d > 31 || (mo !== null && (mo < 1 || mo > 12))) return null;
    if (mo !== null) {
      // a full date: the next time it comes round
      const y = Number(today.slice(0, 4));
      const thisYear = `${y}-${pad(mo)}-${pad(d)}`;
      nextDueDate = thisYear >= today ? thisYear : `${y + 1}-${pad(mo)}-${pad(d)}`;
      // "ngày 15/8" without "hằng tháng" is a yearly date
      if (!saidCycle) cycle = "yearly";
    } else nextDueDate = nextMonthly(today, d, cycle === "quarterly" ? 3 : cycle === "yearly" ? 12 : 1);
    rest = cut(rest, plain, day).rest;
  }
  const name = tidy(rest).slice(0, 60);
  if (!name) return null;
  const guessed = !nextDueDate;
  if (!nextDueDate) {
    const step = { weekly: 0, monthly: 1, quarterly: 3, yearly: 12, custom: 1 }[cycle];
    nextDueDate = step
      ? addMonths(today, step)
      : new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  }
  return { name, amount: a.amount, cycle, nextDueDate, autoRecord: !!auto, guessedDate: guessed };
}
