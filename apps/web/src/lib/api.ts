import { tg } from "./telegram";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// Mini App bearer token is held in memory only (never localStorage).
let bearer: string | null = null;

export const newKey = () => crypto.randomUUID();
export const hasSession = () => bearer !== null;

async function request(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const headers = new Headers(init.headers);
  if (bearer) headers.set("authorization", `Bearer ${bearer}`);
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      ...init,
      headers,
      credentials: "same-origin",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ApiError("Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.", "NETWORK", 0);
  }
  if (res.status === 401 && retry && tg() && !path.startsWith("/auth/telegram")) {
    await telegramLogin();
    return request(path, init, false);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { message: string; code: string } } | null;
    throw new ApiError(body?.error?.message ?? "Đã xảy ra lỗi.", body?.error?.code ?? "UNKNOWN", res.status);
  }
  return res;
}

export async function api<T>(path: string, method = "GET", body?: unknown, idempotencyKey?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["content-type"] = "application/json";
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  const res = await request(path, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  return ((await res.json()) as { data: T }).data;
}

export async function telegramLogin(): Promise<void> {
  const app = tg();
  if (!app) return;
  const r = await api<{ token: string }>("/auth/telegram", "POST", { initData: app.initData });
  bearer = r.token;
}

export async function download(path: string, filename: string) {
  // Telegram's embedded webview does not reliably save blob downloads; the bot can send the files instead.
  if (tg()) throw new ApiError("Trong Telegram, hãy gửi /export cho bot để nhận file CSV và backup.", "UNSUPPORTED", 0);
  const blob = await (await request(path)).blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
