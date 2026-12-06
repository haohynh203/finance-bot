import type { Env } from "../env";
import { formatNotice, HTML } from "../utils/telegramHtml";

export interface InlineButton {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
}

export class TelegramSendError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Minimal sendMessage for cron notifications, with timeout and bounded retry. Never logs the token. */
export function sendTelegramMessage(
  env: Env,
  chatId: number,
  text: string,
  buttons?: InlineButton[][],
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  return sendHtml(env, chatId, formatNotice(text), buttons, fetchFn);
}

/** For text that is already Telegram HTML (every dynamic part escaped by the caller). */
export function sendTelegramHtml(
  env: Env,
  chatId: number,
  html: string,
  buttons?: InlineButton[][],
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  return sendHtml(env, chatId, html.slice(0, 3800), buttons, fetchFn);
}

async function sendHtml(
  env: Env,
  chatId: number,
  html: string,
  buttons: InlineButton[][] | undefined,
  fetchFn: typeof fetch,
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) throw new TelegramSendError(0, "TELEGRAM_BOT_TOKEN is not configured");
  let lastStatus = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      res = await fetchFn(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          chat_id: chatId,
          text: html,
          ...HTML,
          ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
        }),
      });
    } catch {
      // A timeout may mean Telegram already accepted the message: do not retry, to avoid duplicates.
      throw new TelegramSendError(0, "network error");
    }
    if (res.ok) return;
    lastStatus = res.status;
    if (res.status !== 429 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
  }
  throw new TelegramSendError(lastStatus, `telegram responded ${lastStatus}`);
}
