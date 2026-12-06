import { guessCategory, stripDiacritics } from "./parser";

/**
 * Reads the text of a bank or e-wallet push notification. It only answers when it is sure:
 * anything with no clear amount or direction comes back with null so the caller can ask the AI
 * (or the user) instead of guessing money.
 */
export interface BankNotification {
  kind: "income" | "expense" | null;
  amount: number | null;
  title: string;
  categoryKey: string | null;
}

// the balance is not the amount: "Số dư: 1,234,567 VND"
const BALANCE_RE =
  /(?:so du(?: kha dung| cuoi)?|sd|balance|bal)\s*[:=-]?\s*[+-]?\s*\d[\d.,]*\s*(?:vnd|d|₫)?(?![a-z0-9])/g;
const WITH_UNIT_RE = /(?<![a-z0-9.,])([+-])?\s?(\d{1,3}(?:[.,]\d{3})+|\d+)\s?(?:vnd|d|₫)(?![a-z0-9])/g;
const AFTER_LABEL_RE =
  /(?:so tien|gd|giao dich|bien dong|amount)\s*[:-]?\s*([+-])?\s*(\d{1,3}(?:[.,]\d{3})+|\d+)(?![a-z0-9.,])/g;

const NOTE_RE = /(?:\bnd\b|noi dung(?: ck| chuyen khoan)?|\bcontent\b|\bmemo\b|loi nhan)\s*[:-][^\n|]*/g;
const INCOME_RE =
  /(?<![a-z])(nhan duoc|da nhan|nhan tien|tien vao|cong tien|ghi co|credit|received|hoan tien|so du(?: tai khoan)? (?:da )?tang)(?![a-z])/;
const EXPENSE_RE =
  /(?<![a-z])(thanh toan|da chuyen|chuyen tien thanh cong|tru tien|ghi no|debit|rut tien|payment|paid|so du(?: tai khoan)? (?:da )?giam)(?![a-z])/;

function toAmount(raw: string): number | null {
  const parts = raw.split(/[.,]/);
  // "50,000" and "1.250.000" are thousands; a short last group ("50000.00") is a fraction to drop
  const thousands = parts.length > 1 && parts.slice(1).every((p) => p.length === 3);
  const digits = thousands ? parts.join("") : parts[0]!;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n > 0 && n <= 1e12 ? n : null;
}

function readAmount(plain: string): { amount: number | null; sign: string | null } {
  const text = plain.replace(BALANCE_RE, " ");
  let found = [...text.matchAll(WITH_UNIT_RE)];
  if (!found.length) found = [...text.matchAll(AFTER_LABEL_RE)];
  const values = found.map((m) => ({ sign: m[1] ?? null, amount: toAmount(m[2]!) }));
  const distinct = new Set(values.map((v) => v.amount));
  // several different amounts: not sure which one is the transaction
  if (!values.length || distinct.size !== 1 || values[0]!.amount === null) return { amount: null, sign: null };
  const signs = new Set(values.map((v) => v.sign).filter(Boolean));
  return { amount: values[0]!.amount, sign: signs.size === 1 ? [...signs][0]! : null };
}

function readTitle(text: string, kind: "income" | "expense" | null): string {
  const note = text.match(
    /(?:\bND\b|n[ộo]i dung(?: ck| chuy[ểe]n kho[ảa]n)?|\bcontent\b|\bmemo\b|l[ờo]i nh[ắa]n)\s*[:-]\s*([^\n|]+)/iu,
  )?.[1];
  const clean = (note ?? "")
    .replace(/\s+(?:SD|số dư|so du|balance)\b.*$/iu, "")
    .replace(/\d{8,}/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  // banks often write the whole note in capitals
  const sentence = clean === clean.toUpperCase() ? clean.toLowerCase() : clean;
  if (sentence) return sentence.charAt(0).toUpperCase() + sentence.slice(1);
  return kind === "income" ? "Nhận tiền" : "Thanh toán";
}

export function parseBankNotification(text: string): BankNotification {
  const plain = stripDiacritics(text.toLowerCase());
  const { amount, sign } = readAmount(plain);
  // the note is typed by the sender ("nạp tiền vào ví"): it says nothing about which way the money went
  const words = plain.replace(NOTE_RE, " ");
  const income = INCOME_RE.test(words);
  const expense = EXPENSE_RE.test(words);
  let kind: "income" | "expense" | null = null;
  if (sign === "+") kind = "income";
  else if (sign === "-") kind = "expense";
  else if (income !== expense) kind = income ? "income" : "expense";
  // a sign that contradicts the words ("+" with "thanh toán") is not trusted either
  if ((sign === "+" && expense && !income) || (sign === "-" && income && !expense)) kind = null;
  const title = readTitle(text, kind);
  const categoryKey = kind ? (guessCategory(stripDiacritics(title.toLowerCase()), kind) ?? null) : null;
  return { kind, amount, title, categoryKey: categoryKey ?? (kind === "income" ? "other_income" : null) };
}

/** OTPs and security codes must never be stored or sent anywhere. */
export function looksLikeOtp(text: string): boolean {
  return /\b(otp|ma xac thuc|ma xac nhan|smart otp|verification code|mat khau)\b/.test(
    stripDiacritics(text.toLowerCase()),
  );
}

const PROMO_RE =
  /(?<![a-z])(uu dai|khuyen mai|nhan qua|qua tang|tang ban|giam (?:toi|den|ngay|\d+ ?%)|hoan tien \d+ ?%|voucher|ma giam gia|tich diem|starpoint|cashback|mo app|mo so tiet kiem|dang ky ngay|dat ve|mua ngay|kham pha|chuong trinh|sinh nhat|su kien|tai app|cap nhat ung dung|ban tin|nang cap|bao tri|gian doan|nap san)(?![a-z])/;

/**
 * Advertising or service notices from a bank app (maintenance, upgrades) ("Ưu đãi giảm 100.000 VND…"). Only call it when the text also has no
 * clear transaction in it, because a real note ("quà tặng") can contain the same words.
 */
export function looksPromotional(text: string): boolean {
  return PROMO_RE.test(stripDiacritics(text.toLowerCase()).replace(NOTE_RE, " "));
}

const TRANSACTION_SIGNAL_RE =
  /(?<![a-z])(so du|sd|bien dong|giao dich|gd|tai khoan|tk|stk|chuyen khoan|ghi no|ghi co|chi tieu|vua nhan|vua chuyen|vua tra)(?![a-z])|\d\s?(nghin|ngan|trieu|ty|tram|k|d|vnd|usd)(?![a-z])/;

/**
 * Does the text read like a bank or wallet movement at all (an amount, a balance, an account)? A notice
 * with none of that, such as "the bank is upgrading tonight", is not worth asking the owner about.
 */
export function looksLikeTransaction(text: string): boolean {
  return TRANSACTION_SIGNAL_RE.test(stripDiacritics(text.toLowerCase()).replace(NOTE_RE, " "));
}
