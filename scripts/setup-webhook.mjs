// Register the Telegram webhook, command list and Mini App menu button.
// Usage: TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... APP_URL=https://... node scripts/setup-webhook.mjs [--info|--delete]
const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret, APP_URL } = process.env;
if (!token) throw new Error("TELEGRAM_BOT_TOKEN is required");
const mode = process.argv[2];

async function tg(method, body = {}) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(`${method} failed: ${json.description}`); // never print the URL (contains the token)
  return json.result;
}

if (mode === "--info") console.log(await tg("getWebhookInfo"));
else if (mode === "--delete") console.log(await tg("deleteWebhook"));
else {
  if (!secret || !/^[A-Za-z0-9_-]{16,256}$/.test(secret))
    throw new Error("TELEGRAM_WEBHOOK_SECRET must be 16-256 chars of A-Z a-z 0-9 _ -");
  if (!APP_URL?.startsWith("https://")) throw new Error("APP_URL must be https");
  const base = APP_URL.replace(/\/$/, "");
  // max_connections=1 delivers updates one at a time, keeping rapid consecutive messages in order.
  await tg("setWebhook", {
    url: `${base}/telegram/webhook`,
    secret_token: secret,
    allowed_updates: ["message", "callback_query"],
    max_connections: 1,
  });
  const commands = {
    start: "Bắt đầu",
    help: "Trợ giúp",
    menu: "Menu chính",
    add: "Thêm giao dịch",
    income: "Thêm thu nhập",
    expense: "Thêm chi tiêu",
    transfer: "Chuyển tiền",
    balance: "Số dư",
    wallet: "Ví của tôi",
    today: "Hôm nay",
    week: "Tuần này",
    month: "Tháng này",
    year: "Năm nay",
    budget: "Ngân sách",
    saving: "Tiết kiệm",
    subscription: "Thanh toán định kỳ",
    sub: "Thêm khoản định kỳ: /sub Netflix 260k ngày 5",
    goal: "Mục tiêu tiết kiệm: /goal laptop 15tr",
    debt: "Sổ nợ",
    ask: "Hỏi AI về chi tiêu",
    pending: "Khoản đang chờ xác nhận",
    history: "Lịch sử",
    search: "Tìm kiếm",
    skipped: "Thông báo app đã bỏ qua",
    report: "Báo cáo",
    export: "Xuất dữ liệu",
    undo: "Hoàn tác",
    clear: "Dọn chat (xóa tin nhắn gần đây)",
    settings: "Cài đặt",
    login: "Đăng nhập Web",
  };
  await tg("setMyCommands", {
    commands: Object.entries(commands).map(([command, description]) => ({ command, description })),
  });
  await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "Dashboard", web_app: { url: base } } });
  console.log("Webhook, commands and menu button configured.");
}
