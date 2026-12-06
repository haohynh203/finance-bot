import { addDays } from "./dates";
import { findAmounts } from "./money";
import { stripDiacritics } from "./parser";

/**
 * Reads sentences about lending and borrowing:
 *   "cho Nam mượn 500k", "Nam mượn 500k"      → lent (Nam owes me)
 *   "mượn Hùng 2tr hạn 15/12", "vay mẹ 1tr"   → borrowed (I owe)
 *   "Nam trả 200k"                             → repaid to me
 *   "trả Hùng 1tr"                             → I repaid
 * A repayment only counts when the caller finds an open debt with that person, so "trả tiền nhà 3tr"
 * stays a normal expense.
 */
export type DebtAction = "lend" | "borrow" | "repay_in" | "repay_out";

export interface ParsedDebt {
  action: DebtAction;
  person: string;
  amount: number;
  dueDate: string | null;
  walletHint: string | null;
}

const ME = "(?:toi|minh|em|anh|chi|tao|to)";
const PATTERNS: Array<[DebtAction, RegExp]> = [
  ["lend", /^cho (?<p>.+?) (?:muon|vay)(?: tien)?$/],
  ["borrow", new RegExp(`^(?:${ME} )?(?:muon|vay)(?: tien)?(?: cua| tu)? (?<p>.+)$`)],
  ["lend", new RegExp(`^(?<p>.+?) (?:muon|vay)(?: tien)?(?: cua ${ME}| ${ME})?$`)],
  ["repay_out", new RegExp(`^(?:${ME} )?(?:da )?tra(?: lai| no)?(?: tien)?(?: cho)? (?<p>.+)$`)],
  ["repay_in", new RegExp(`^(?<p>.+?) (?:da )?(?:tra|hoan|gui)(?: lai| no)?(?: tien)?(?: cho ${ME}| ${ME})?$`)],
];

export const DUE_RE = /\s*(?:han|het han|den han|truoc)(?: ngay)?\s+(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2}|\d{4}))?/;
const WALLETS: Array<[RegExp, string]> = [
  [/\s*(?:bang |qua )?tien mat/, "tien mat"],
  [/\s*(?:bang |qua )?(?:chuyen khoan|ngan hang|banking|ck)(?![a-z])/, "bank"],
  [/\s*(?:bang |qua )?momo(?![a-z])/, "momo"],
];
// words that are never a person in these sentences
const NOT_A_PERSON = /^(?:tien|no|lai|het|xong|roi|duoc|ngay|hom nay|hom qua)$/;

/** Strip marks char by char so positions in the plain text match the original. */
export const alignedPlain = (s: string) =>
  [...s].map((ch) => stripDiacritics(ch.toLowerCase()).charAt(0) || ch).join("");

export function dueFrom(m: RegExpMatchArray, today: string): string | null {
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : Number(today.slice(0, 4));
  if (d < 1 || d > 31 || mo < 1 || mo > 12) return null;
  let date = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  // "hạn 5/1" written in December means next January
  if (!m[3] && date < addDays(today, -7)) date = `${y + 1}${date.slice(4)}`;
  return date;
}

export function parseDebtText(input: string, today: string): ParsedDebt | null {
  const text = input.normalize("NFC").replace(/\s+/g, " ").trim();
  if (text.length > 120) return null;
  const amounts = findAmounts(text);
  if (amounts.length !== 1) return null;
  const a = amounts[0]!;
  let rest = `${text.slice(0, a.index)} ${text.slice(a.index + a.length)}`.replace(/\s+/g, " ").trim();
  let plain = alignedPlain(rest);

  let dueDate: string | null = null;
  const due = plain.match(DUE_RE);
  if (due) {
    dueDate = dueFrom(due, today);
    const cut = (s: string) => s.slice(0, due.index) + s.slice(due.index! + due[0].length);
    rest = cut(rest);
    plain = cut(plain);
  }
  let walletHint: string | null = null;
  for (const [re, hint] of WALLETS) {
    const m = plain.match(re);
    if (!m) continue;
    walletHint = hint;
    const cut = (s: string) => s.slice(0, m.index) + s.slice(m.index! + m[0].length);
    rest = cut(rest);
    plain = cut(plain);
    break;
  }
  rest = rest.replace(/[.,!]+$/, "").trim();
  plain = plain.replace(/[.,!]+$/, "").trim();

  for (const [action, re] of PATTERNS) {
    const m = new RegExp(re.source, "d").exec(plain);
    const span = m?.indices?.groups?.p;
    if (!m || !span) continue;
    const person = rest.slice(span[0], span[1]).trim();
    const words = alignedPlain(person).split(" ");
    if (!person || words.length > 4 || /\d/.test(person) || NOT_A_PERSON.test(alignedPlain(person))) continue;
    return {
      action,
      person: person.charAt(0).toUpperCase() + person.slice(1),
      amount: a.amount,
      dueDate,
      walletHint,
    };
  }
  return null;
}

/** Compare names the way people type them: "hùng", "Hung", "HÙNG" are the same person. */
export const personKey = (name: string) => alignedPlain(name.normalize("NFC")).replace(/\s+/g, " ").trim();
