import { DEFAULT_CATEGORIES } from "./constants";
import { addDays, isRealDate, parseYmd, ymd } from "./dates";
import { findAmounts } from "./money";

/** Rule-based natural-language transaction parser (Vietnamese + English). AI is only a fallback. */

export type ParsedKind = "income" | "expense" | "transfer";

export interface ParsedItem {
  kind: ParsedKind;
  amount: number;
  title: string;
  categoryKey: string | null;
  walletHint: string | null;
  toWalletHint: string | null;
  date: string; // local YYYY-MM-DD
}

export interface ParseResult {
  items: ParsedItem[];
  /** Pieces that looked like a transaction but had no clear amount. */
  unresolved: string[];
  /** Understood but ambiguous (withdrawal, loan, split bill): ask instead of guessing. */
  questions: string[];
  /** True when the rules could not confidently understand the text (candidate for AI). */
  complex: boolean;
}

export function stripDiacritics(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
}

export function normalizeInput(s: string): string {
  return s.replace(/\s+/g, " ").replace(/[“”]/g, '"').trim();
}

/**
 * Vietnamese words that differ only by diacritics mean different things (thưởng/thương/thường,
 * lương/lượng), so accented input is matched with its accents; only unaccented input is matched loosely.
 */
const INCOME_ACCENTED =
  /(?<!\p{L})(nhận|lương|thưởng|được cho|được tặng|được lì xì|thu nhập|phụ cấp|hoàn tiền|bán|thanh lý|salary|bonus|received|income|refund)(?!\p{L})/u;
/** Unaccented "ban" is also "bạn" (a friend), so selling is only read in phrases that say what was sold. */
const INCOME_PLAIN =
  /(?<![a-z])(nhan|luong|thuong|duoc cho|duoc tang|duoc li xi|thu nhap|phu cap|hoan tien|ban (?:do|hang|lai|xe|dien thoai|may)|thanh ly|salary|bonus|received|income|refund)(?![a-z])/;
/** A sentence that starts by paying for something is an expense, whatever it pays for. */
const PAYING_ACCENTED = /^(?:(?:hôm qua|hôm nay|hôm kia)\s+)?(mua|trả|đóng|nộp|chi)(?!\p{L})/u;
const PAYING_PLAIN = /^(?:(?:hom qua|hom nay|hom kia)\s+)?(mua|tra|dong|nop|chi)(?![a-z])/;

/** "thu …" opens a collection. Only the exact word: thử, thư, thú and thủ are other words. */
const COLLECTING_ACCENTED = /^thu(?!\p{L})/u;
/** Without accents those collide, so common non-income phrases are excluded (thú cưng, thử món…). */
const COLLECTING_PLAIN = /^thu(?![a-z])(?! (?:cung|mon|vien|gian|giam|duong|nghiem)(?![a-z]))/;

export function looksLikeIncome(piece: string): boolean {
  const lower = piece.normalize("NFC").toLowerCase().trim();
  const plain = stripDiacritics(lower);
  const accented = plain !== lower.normalize("NFD");
  const start = (accented ? lower : plain).replace(TIME_RE, "").trim();
  if ((accented ? COLLECTING_ACCENTED : COLLECTING_PLAIN).test(start)) return true;
  return accented
    ? !PAYING_ACCENTED.test(lower) && INCOME_ACCENTED.test(lower)
    : !PAYING_PLAIN.test(plain) && INCOME_PLAIN.test(plain);
}
const TRANSFER_RE = /\b(chuyen|transfer|rut)\b.*\b(tu|from)\b\s+(.+?)\s+\b(sang|qua|den|vao|to|into)\b\s+(.+)$/;
const WALLET_HINT_RE =
  /\b(bang|qua|tu|tren|from|by|via|using)\s+(tien mat|cash|ngan hang|bank|the|card|momo|zalopay|zalo pay|vnpay|shopeepay|vi|ewallet|[a-z0-9]+bank|vcb|tcb|mb|acb|bidv|vietinbank|tpbank)\b/;

/**
 * Wallet words that are clear without "bằng/qua": "ăn sáng 30k tiền mặt". Short or common words
 * (thẻ, ví, mb) still need the preposition.
 */
const BARE_WALLETS: Record<string, string> = {
  "tien mat": "cash",
  cash: "cash",
  "ngan hang": "bank",
  banking: "bank",
  bank: "bank",
  "chuyen khoan": "bank",
  momo: "ewallet",
  zalopay: "ewallet",
  "zalo pay": "ewallet",
  vnpay: "ewallet",
  shopeepay: "ewallet",
};
const BARE_WALLET_RE = new RegExp(`(?<![a-z0-9])(${Object.keys(BARE_WALLETS).join("|")})(?![a-z0-9])`, "g");

/** Words that name a bank or card but that no wallet rule resolves: only the AI can tell which wallet is meant. */
const UNKNOWN_WALLET_RE =
  /(?<![a-z0-9])(ck|qr|visa|mastercard|atm|vcb|vietcombank|tcb|techcombank|mb|mbbank|acb|bidv|agribank|sacombank|tpbank|vpbank|hdbank|ocb|msb|vib|shb|vietinbank)(?![a-z0-9])/;
/** Verbs of money moving between people, without a clear direction ("chuyển cho mẹ 1tr"). */
const MOVING_RE = /(?<![a-z0-9])(chuyen|gui|dua|tang|ck)(?![a-z0-9])/;

/** The wallet a sentence names, with or without "bằng/qua"; null when it names none. */
function walletHintOf(plain: string): string | null {
  return plain.match(WALLET_HINT_RE)?.[2] ?? plain.match(BARE_WALLET_RE)?.[0] ?? null;
}

/** Accented input is matched with accents ("tôi qua nhà" is not "tối qua"); unaccented input loosely. */
function matcher(text: string) {
  const lower = text.normalize("NFC").toLowerCase().trim();
  const plain = stripDiacritics(lower);
  const accented = plain !== lower.normalize("NFD");
  const bounded = (src: string) => new RegExp(`(?<!\\p{L})(?:${src})(?!\\p{L})`, "u");
  return {
    has: (withAccents: string, without: string) =>
      bounded(accented ? withAccents : without).test(accented ? lower : plain),
    plain,
  };
}

const YESTERDAY = "hôm qua|tối qua|sáng qua|trưa qua|chiều qua|đêm qua|yesterday|last night";
const TODAY_WORDS = "hôm nay|sáng nay|trưa nay|chiều nay|tối nay|today";
const TIME_RE = new RegExp(
  `(?<!\\p{L})(?:hôm kia|${YESTERDAY}|${TODAY_WORDS}|${stripDiacritics(`hôm kia|${YESTERDAY}|${TODAY_WORDS}`)})(?!\\p{L})`,
  "giu",
);

const NUMBER_WORDS = "một|hai|ba|bốn|tư|năm|lăm|sáu|bảy|tám|chín|mốt|mười|mươi|vài|nửa";
const MONEY_WORDS = "trăm|nghìn|ngàn|triệu|chục|tỷ|lít|xị";
/** "hai trăm nghìn", "năm chục": the rules do not read written-out numbers, AI may. */
function hasWrittenAmount(piece: string): boolean {
  return matcher(piece).has(
    `(?:${NUMBER_WORDS}|\\d+)\\s+(?:${MONEY_WORDS})`,
    `(?:${stripDiacritics(NUMBER_WORDS)}|\\d+)\\s+(?:${stripDiacritics(MONEY_WORDS)})`,
  );
}

const PERSON =
  "(?:me|ba|bo|ma|cha|ong|ong noi|ong ngoai|ba noi|ba ngoai|noi|ngoai|anh|chi|co|chu|di|cau|bac|ban|sep|cong ty|nguoi yeu|vo|chong)";
const TO_ME = "(?: (?:minh|toi|em|con|tui|tien))*";
const GIVER = new RegExp(`^${PERSON}(?: (?:moi|vua))? cho${TO_ME}$`);
/** "mẹ chuyển lại", "ba gửi cho con": someone sends money, and nobody but me is named as receiving it. */
const SENDER = new RegExp(
  `^${PERSON}(?: (?:moi|vua|da))? (?:chuyen khoan|chuyen|gui|tra|dua|ck|bank)(?: (?:lai|tra))?(?: cho)?${TO_ME}$`,
);
/** Unaccented "chi" is "chị" or "chi" (spend); these phrases are read as spending. */
const SPENDING_CHI = /^chi (?:cho con|chuyen|gui|tra|dua|ck|bank)(?![a-z])/;

/**
 * "mẹ cho 500k" is money received; "cho mẹ 500k" is not. `rest` is the sentence without the amount.
 * Returns the income category, or null when nobody is giving me money.
 */
function receivedFromPerson(rest: string): "gift" | "other_income" | null {
  const sentence = rest
    .replace(TIME_RE, "")
    .replace(/(?<!\p{L})(?:(?:ngày|ngay)\s+)?\d{1,2}\/\d{1,2}(?:\/\d{4})?(?!\d)/giu, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^thu(?:\s+(?:tiền|tien))?\s+/iu, "");
  const m = matcher(sentence);
  const plain = m.plain.replace(/\s+/g, " ").trim();
  const lower = sentence.normalize("NFC").toLowerCase();
  const accented = stripDiacritics(lower) !== lower.normalize("NFD");
  // In accented text a bare "chi" is the verb, not "chị".
  if ((accented && /^chi(?!\p{L})/u.test(lower)) || (!accented && SPENDING_CHI.test(plain))) return null;
  if (m.has("cho", "cho") && GIVER.test(plain)) return "gift";
  return SENDER.test(plain) ? "other_income" : null;
}

const ASK = {
  loan: "Đây là khoản vay/mượn nên mình không tự xếp thu hay chi. Nếu vẫn muốn ghi: /expense (tiền ra) hoặc /income (tiền vào), kèm nội dung.",
  split: "Bạn chia tiền: phần của bạn là bao nhiêu? Hãy nhắn đúng số bạn chi, ví dụ “ăn tối 100k”.",
  twoWallets:
    "Câu này nhắc tới hai ví nên mình chưa rõ tiền đi đâu. Nếu là chuyển tiền, hãy viết: “chuyển 500k từ tiền mặt sang ngân hàng”.",
  withdraw: "Bạn rút từ ví nào sang ví nào? Ví dụ: “rút 500k từ ngân hàng sang tiền mặt”.",
};

function ambiguity(piece: string): keyof typeof ASK | null {
  const m = matcher(piece);
  if (m.has("mượn|vay", "cho(?: [a-z]+)* (?:vay|muon)|muon|di vay")) return "loan";
  if (m.has("chia\\s+(?:\\d+|đôi|ba|tư)", "chia\\s+(?:\\d+|doi|ba|tu)")) return "split";
  const kinds = new Set(
    [...stripDiacritics(piece.toLowerCase()).matchAll(BARE_WALLET_RE)].map((w) => BARE_WALLETS[w[1]!]),
  );
  if (kinds.size > 1) return "twoWallets";
  const start = piece.replace(TIME_RE, "").trim();
  if (/^(?:(?:vừa|mới|vua|moi)\s+)*(?:rút|rut)(?!\p{L})/iu.test(start)) return "withdraw";
  return null;
}

/** "1/2 kg thịt" is a quantity, not the 1st of February. */
const QUANTITY_ACCENTED = "kg|ký|lít|phần|suất|cái|hộp|chiếc";
const NOT_QUANTITY = (units: string) => `(?!\\s*(?:${units})(?!\\p{L}))`;
const DAY_MONTH = new RegExp(
  `\\b(\\d{1,2})\\/(\\d{1,2})(?:\\/(\\d{4}))?\\b${NOT_QUANTITY(stripDiacritics(QUANTITY_ACCENTED))}`,
  "u",
);
const LEADING_DATE = new RegExp(
  `^\\s*\\d{1,2}\\/\\d{1,2}(?:\\/\\d{4})?(?!\\d)${NOT_QUANTITY(`${QUANTITY_ACCENTED}|${stripDiacritics(QUANTITY_ACCENTED)}`)}`,
  "iu",
);

/** The date a piece of text names, or null when it names none. */
function detectDate(text: string, today: string): string | null {
  const m = matcher(text);
  const said = (words: string) => m.has(words, stripDiacritics(words));
  if (said("hôm kia")) return addDays(today, -2);
  if (said(YESTERDAY)) return addDays(today, -1);
  if (said(TODAY_WORDS)) return today;
  const d = m.plain.match(DAY_MONTH);
  if (d) {
    const [day, month, year] = [Number(d[1]), Number(d[2]), d[3] ? Number(d[3]) : null];
    let date = ymd(year ?? parseYmd(today).y, month, day);
    // Records are about the past: without a year, "28/12" typed in January means last December.
    if (!year && date > addDays(today, 7)) date = ymd(parseYmd(today).y - 1, month, day);
    if (isRealDate(date)) return date;
  }
  return null;
}

export function guessCategory(norm: string, kind: "income" | "expense"): string | null {
  let best: { key: string; len: number } | null = null;
  for (const c of DEFAULT_CATEGORIES) {
    if (c.kind !== kind) continue;
    for (const k of c.keywords) {
      const re = new RegExp(`(^|[^a-z])${k.trim().replace(/ /g, "\\s+")}([^a-z]|$)`);
      if (re.test(norm) && (!best || k.length > best.len)) best = { key: c.key, len: k.length };
    }
  }
  return best?.key ?? null;
}

const BARE_ACCENTED = "tiền mặt|cash|banking|bank|chuyển khoản|momo|zalopay|zalo pay|vnpay|shopeepay";
// only at the edges: "phí ngân hàng" keeps its words
const BARE_TITLE_END = new RegExp(`\\s+(?:${BARE_ACCENTED}|${stripDiacritics(BARE_ACCENTED)})\\s*$`, "iu");
const BARE_TITLE_START = new RegExp(`^(?:${BARE_ACCENTED}|${stripDiacritics(BARE_ACCENTED)})\\s+`, "iu");
/** "ngân hàng" can be part of what was bought ("phí ngân hàng"): it is dropped only if two words remain. */
const BANK_TITLE_END = /^(.+\s.+?)\s+(?:ngân hàng|ngan hang)$/iu;

function cleanTitle(original: string, start: number, len: number): string {
  const t = (original.slice(0, start) + " " + original.slice(start + len))
    .replace(TIME_RE, "")
    .replace(LEADING_DATE, "")
    .replace(/(?<!\p{L})(?:ngày\s+)\d{1,2}\/\d{1,2}(?:\/\d{4})?(?!\d)/giu, "")
    .replace(/(?<!\p{L})(bằng|qua|trên|by|via)\s+(tiền mặt|cash|ngân hàng|bank|thẻ|card|momo|zalopay)(?!\p{L})/giu, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, "")
    .replace(BARE_TITLE_END, "")
    .replace(BARE_TITLE_START, "")
    .replace(BANK_TITLE_END, "$1")
    // fillers: "vừa …" at the start, "… hết/mất/tốn" right before the amount
    .replace(/^(?:(?:vừa|mới|vua)\s+)+/iu, "")
    .replace(/\s+(?:hết|mất|tốn|het)$/iu, "")
    .trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}

function splitPieces(text: string): string[] {
  const out: string[] = [];
  for (const sentence of text.split(/\s*(?:[;\n]|,\s+)\s*/u)) {
    // A conjunction only separates transactions when the left side has its own number:
    // "mua bánh và sữa 30k" is one purchase.
    const parts = sentence.split(/(\s+(?:và|va|and|với|voi|\+|&)\s+)/iu);
    let held = "";
    for (let i = 0; i < parts.length; i += 2) {
      const piece = held + parts[i]!;
      if (!/\d/.test(piece) && i + 2 < parts.length) held = piece + parts[i + 1]!;
      else {
        out.push(piece);
        held = "";
      }
    }
  }
  return out.filter((p) => p.trim().length > 0).flatMap(splitAtAmounts);
}

/**
 * "ăn sáng 30k ăn trưa 50k": several amounts with no comma between them. When every amount closes its own
 * words ("ăn sáng" 30k, "ăn trưa" 50k) and nothing but punctuation follows the last one, each is an entry.
 * Anything else ("30k ăn sáng 50k ăn trưa") stays whole and is left to the AI or a question.
 */
function splitAtAmounts(piece: string): string[] {
  const amounts = findAmounts(piece).sort((a, b) => a.index - b.index);
  if (amounts.length < 2) return [piece];
  const out: string[] = [];
  let from = 0;
  for (const a of amounts) {
    const words = piece.slice(from, a.index);
    if (!/\p{L}/u.test(words)) return [piece];
    out.push(piece.slice(from, a.index + a.length).trim());
    from = a.index + a.length;
  }
  return /\p{L}/u.test(piece.slice(from)) ? [piece] : out;
}

export function parseTransactionText(
  input: string,
  today: string,
  /** explicit: the user already chose income/expense, so nothing is asked. */
  opts: { explicit?: boolean } = {},
): ParseResult {
  const text = normalizeInput(input);
  const norm = stripDiacritics(text.toLowerCase());

  // Transfers are a whole-sentence construct
  const tm = norm.match(TRANSFER_RE);
  if (tm) {
    const amounts = findAmounts(text);
    if (amounts.length === 1) {
      const strip = (s: string) =>
        s
          .replace(/\b(hom qua|hom nay|hom kia)\b/g, "")
          .replace(/[.,!]+$/, "")
          .trim();
      return {
        items: [
          {
            kind: "transfer",
            amount: amounts[0]!.amount,
            title: "Chuyển tiền",
            categoryKey: null,
            walletHint: strip(tm[3]!),
            toWalletHint: strip(tm[5]!),
            date: detectDate(text, today) ?? today,
          },
        ],
        unresolved: [],
        questions: [],
        complex: false,
      };
    }
    return { items: [], unresolved: [text], questions: [], complex: amounts.length > 1 };
  }

  const items: ParsedItem[] = [];
  const unresolved: string[] = [];
  const questions = new Set<string>();
  let complex = false;
  const sharedWallet = walletHintOf(norm);
  const pieces = splitPieces(text);
  const named = pieces.map((piece) => detectDate(piece, today));
  // One date in the whole sentence covers all of it. With several, each carries on until the next.
  const only = new Set(named.filter(Boolean)).size <= 1 ? (named.find(Boolean) ?? today) : null;
  let carried = today;
  for (const [index, piece] of pieces.entries()) {
    carried = named[index] ?? carried;
    const date = only ?? carried;
    const pnorm = stripDiacritics(piece.toLowerCase());
    const amounts = findAmounts(piece);
    if (amounts.length === 0) {
      if (hasWrittenAmount(piece)) complex = true;
      if (/\d/.test(piece) || piece.split(" ").length > 1) unresolved.push(piece);
      continue;
    }
    if (amounts.length > 1) {
      complex = true;
      unresolved.push(piece);
      continue;
    }
    const a = amounts[0]!;
    const unclear = opts.explicit ? null : ambiguity(piece);
    if (unclear) {
      questions.add(ASK[unclear]);
      if (unclear === "split") complex = true;
      continue;
    }
    const received = receivedFromPerson(piece.slice(0, a.index) + piece.slice(a.index + a.length));
    const kind = received || looksLikeIncome(piece) ? "income" : "expense";
    const title = cleanTitle(piece, a.index, a.length) || (kind === "income" ? "Thu nhập" : "Chi tiêu");
    const categoryKey =
      received === "gift" ? "gift" : (guessCategory(pnorm, kind) ?? (kind === "income" ? "other_income" : null));
    const walletHint = walletHintOf(pnorm) ?? sharedWallet;
    // What the rules cannot decide is left to the AI (when it is on); otherwise the defaults apply.
    if (
      (kind === "expense" && !categoryKey) ||
      (!walletHint && UNKNOWN_WALLET_RE.test(pnorm)) ||
      (!opts.explicit && kind === "expense" && MOVING_RE.test(pnorm))
    )
      complex = true;
    items.push({
      kind,
      amount: a.amount,
      title,
      categoryKey,
      walletHint,
      toWalletHint: null,
      date,
    });
  }
  return { items, unresolved, questions: [...questions], complex };
}
