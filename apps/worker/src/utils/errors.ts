import type { ContentfulStatusCode } from "hono/utils/http-status";

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "SESSION_EXPIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "DUPLICATE"
  | "RATE_LIMITED"
  | "INSUFFICIENT_BALANCE"
  | "DATABASE_UNAVAILABLE"
  | "UPSTREAM_UNAVAILABLE"
  | "IDEMPOTENCY_MISMATCH"
  | "INTERNAL_ERROR";

const MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_ERROR: "Dữ liệu không hợp lệ.",
  UNAUTHORIZED: "Bạn cần đăng nhập để tiếp tục.",
  SESSION_EXPIRED: "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.",
  FORBIDDEN: "Bạn không có quyền thực hiện thao tác này.",
  NOT_FOUND: "Không tìm thấy dữ liệu.",
  CONFLICT: "Dữ liệu đã thay đổi, vui lòng tải lại.",
  DUPLICATE: "Dữ liệu này đã tồn tại.",
  RATE_LIMITED: "Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.",
  INSUFFICIENT_BALANCE: "Số dư ví không đủ cho giao dịch này.",
  DATABASE_UNAVAILABLE: "Cơ sở dữ liệu tạm thời không khả dụng, vui lòng thử lại.",
  UPSTREAM_UNAVAILABLE: "Dịch vụ bên ngoài tạm thời không khả dụng.",
  IDEMPOTENCY_MISMATCH: "Khóa Idempotency-Key đã được dùng cho yêu cầu khác.",
  INTERNAL_ERROR: "Đã xảy ra lỗi, vui lòng thử lại sau.",
};

const STATUS: Record<ErrorCode, ContentfulStatusCode> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  SESSION_EXPIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  DUPLICATE: 409,
  RATE_LIMITED: 429,
  INSUFFICIENT_BALANCE: 422,
  DATABASE_UNAVAILABLE: 503,
  UPSTREAM_UNAVAILABLE: 503,
  IDEMPOTENCY_MISMATCH: 422,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  readonly status: ContentfulStatusCode;
  constructor(
    readonly code: ErrorCode,
    message?: string,
    readonly details?: unknown,
  ) {
    super(message ?? MESSAGES[code]);
    this.status = STATUS[code];
  }
}

export const notFound = (what = "Không tìm thấy dữ liệu.") => new AppError("NOT_FOUND", what);

/** Map low-level D1/SQLite errors to AppErrors. */
export function mapDbError(err: unknown): AppError | null {
  const msg = err instanceof Error ? `${err.message} ${(err as { cause?: Error }).cause?.message ?? ""}` : String(err);
  if (msg.includes("INSUFFICIENT_BALANCE")) return new AppError("INSUFFICIENT_BALANCE");
  if (/UNIQUE constraint failed/i.test(msg)) return new AppError("DUPLICATE");
  if (/FOREIGN KEY constraint failed/i.test(msg))
    return new AppError("VALIDATION_ERROR", "Dữ liệu liên kết không hợp lệ.");
  if (/CHECK constraint failed/i.test(msg)) return new AppError("VALIDATION_ERROR");
  // Only D1's own errors: a Telegram or Gemini timeout must not look like a database outage.
  if (msg.includes("D1_ERROR")) return new AppError("DATABASE_UNAVAILABLE");
  return null;
}
