# Finance Bot — Hướng dẫn cài đặt

Sổ thu chi cá nhân trên Telegram (bot + Mini App) và Web, chạy trên Cloudflare Workers + D1.
Ứng dụng không kết nối ngân hàng và không chuyển tiền thật.

Mọi lệnh chạy tại thư mục gốc dự án. Làm lần lượt từ bước 1 đến bước 9.

---

## 1. Chuẩn bị

- Node.js (khuyến nghị 24 LTS), tài khoản Cloudflare, tài khoản Telegram.

```bash
npm ci
```

Nếu npm chặn install script của `esbuild` / `workerd` và Wrangler không chạy được: xem `npm install-scripts ls` rồi approve hai gói đó.

## 2. Tạo bot Telegram

1. Nhắn [@BotFather](https://t.me/BotFather) → `/newbot`.
2. Đặt tên hiển thị (vd. `Finance Bot`) và username kết thúc bằng `bot`.
3. Lưu **token**. Không gửi token cho ai, không đưa vào git.

Mỗi bot chỉ có một webhook: đừng dùng token đang được chương trình khác sử dụng.

## 3. Lấy Telegram ID của bạn

Nhắn [@userinfobot](https://t.me/userinfobot) (bot bên thứ ba, chỉ cần bấm Start) và ghi lại số `Id`.
Chưa có cũng được: ở bước 7 đặt tạm `1`, sau bước 8 nhắn bot, bot sẽ từ chối và hiện ID của bạn; đặt lại secret đó.

## 4. Tạo database

```bash
npx wrangler login
npx wrangler d1 create finance-bot
```

Nếu được hỏi có tự thêm vào config không, chọn **No**. Chép `database_id` vừa in ra vào `wrangler.jsonc`. File phải có đúng một mục D1:

```jsonc
"d1_databases": [
  { "binding": "DB", "database_name": "finance-bot", "database_id": "<ID của bạn>", "migrations_dir": "migrations" }
]
```

Đã tạo database từ trước thì bỏ qua lệnh `create` (xem ID bằng `npx wrangler d1 list`). Sau đó tạo bảng:

```bash
npm run db:migrate:remote
```

## 5. Cấu hình

Trong `wrangler.jsonc` → `vars` (không đặt bí mật ở đây):

| Biến           | Giá trị                                                 |
| -------------- | ------------------------------------------------------- |
| `APP_ENV`      | `production`                                            |
| `APP_URL`      | địa chỉ app, `https://`, không có `/` cuối (xem bước 6) |
| `APP_TIMEZONE` | `Asia/Ho_Chi_Minh`                                      |
| `AI_ENABLED`   | `true` để cho phép Gemini (bước 10.2), `false` để tắt   |

## 6. Deploy

```bash
npm run deploy
```

Lệnh in ra địa chỉ dạng `https://finance-bot.<tài-khoản>.workers.dev`. Đặt `APP_URL` đúng địa chỉ đó rồi chạy `npm run deploy` lần nữa.

## 7. Đặt secrets

Tạo hai chuỗi ngẫu nhiên A và B (chạy hai lần), lưu vào trình quản lý mật khẩu:

```bash
openssl rand -hex 32
```

Chạy từng lệnh và dán giá trị khi được hỏi:

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN          # token ở bước 2
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET     # chuỗi A
npx wrangler secret put SESSION_SECRET              # chuỗi B (ít nhất 32 ký tự)
npx wrangler secret put TELEGRAM_ALLOWED_USER_IDS   # vd: 123456789 (nhiều người: ngăn bằng dấu phẩy)
```

Chỉ các ID này dùng được app. Mỗi người có dữ liệu riêng. Secrets có hiệu lực ngay.

## 8. Đăng ký webhook

Cú pháp `read` dưới đây dành cho zsh; giá trị không hiện trên màn hình và không lưu vào file.

```bash
read -rs "TELEGRAM_BOT_TOKEN?Token bot: "; echo
read -rs "TELEGRAM_WEBHOOK_SECRET?Chuỗi A: "; echo
export TELEGRAM_BOT_TOKEN TELEGRAM_WEBHOOK_SECRET
export APP_URL=https://finance-bot.<tài-khoản>.workers.dev

node scripts/setup-webhook.mjs
node scripts/setup-webhook.mjs --info

unset TELEGRAM_BOT_TOKEN TELEGRAM_WEBHOOK_SECRET APP_URL
```

`--info` phải có `url` kết thúc bằng `/telegram/webhook` và không có `last_error_message`.
Script cũng cài danh sách lệnh và nút **Dashboard** (Mini App).

## 9. Kiểm tra

```bash
curl https://<địa-chỉ-app>/api/v1/health      # phải có "database":"ok"
```

Mở **chat riêng** với bot:

- `/start` hiện menu.
- Gửi `cà phê 25k` → bot ghi luôn; bấm **✏️ Sửa** để đổi danh mục/ví hoặc hoàn tác. Xem `/balance`.
- Nút **Dashboard** cạnh ô nhập tin mở Mini App. Lệnh `/login` gửi link đăng nhập Web (dùng một lần, 10 phút).
- Vào **Ví** → **Đối soát** để nhập số tiền đang có thực tế.

Cách nhắn: viết số kèm đơn vị (`25k`, `1tr5`, `2 triệu`, `250.000`). Hiểu được `hôm qua`, `tối qua`, `ngày 20/11`, `mẹ cho 500k`, `chuyển 500k từ ngân hàng sang tiền mặt`.

Khoản thu/chi rõ ràng được **ghi ngay**, sai thì bấm **✏️ Sửa**. Khoản chưa rõ danh mục thì nút chọn danh mục hiện sẵn. Nút **➖ Chi**/**➕ Thu** chỉ hỏi số tiền rồi ghi luôn; **🔁 Chuyển** chọn ví rồi nhập số tiền là xong. Bot chỉ hỏi lại (nút **Lưu**/**Hủy**) với chuyển tiền viết bằng câu, khoản do AI đọc, hoặc khoản đáng ngờ (trùng số tiền gần nhau). Xem các khoản đang chờ: `/pending`. **📊 Tổng quan** gom số dư, tháng này, sổ nợ, khoản sắp đến hạn và khoản đang chờ.

Những việc làm được ngay trong chat:

| Gửi                                                                  | Kết quả                                                                 |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `cho Nam mượn 500k`, `mượn Hùng 2tr hạn 15/12`                       | Ghi vào sổ nợ riêng, số dư ví không đổi. `Nam trả 200k` để trả. `/debt` |
| `/goal mua laptop 15tr hạn 31/3`, `/goal nạp 500k`                   | Mục tiêu tiết kiệm có thanh tiến độ                                     |
| `/sub Netflix 260k ngày 5` (thêm `tự ghi` để tự ghi)                 | Khoản định kỳ, nhắc trước 7/3/1 ngày                                    |
| Ảnh hóa đơn, tin nhắn thoại, câu hỏi `tháng này tiêu gì nhiều nhất?` | Cần bật AI (mục 10.2)                                                   |

Nếu tiền nợ đi qua ngân hàng, giao dịch từ thông báo được gắn vào khoản nợ (tự động khi trùng số tiền trong 3 ngày, hoặc bấm nút 🤝 dưới thông báo): số dư giữ đúng, nhưng khoản đó không tính là thu/chi.

`/settings` bật/tắt AI, báo cáo, nhắc tối khi chưa ghi gì. Khi server gặp lỗi, bot nhắn bạn mã lỗi (tối đa 1 lần/giờ).

---

## 10. Tùy chọn

### 10.1. Dùng trong một nhóm

Chỉ dùng cho nhóm gồm **bạn và các bot**: ai trong nhóm cũng đọc được số dư bot gửi.

1. @BotFather → `/setprivacy` → **Disable**, rồi thêm bot vào nhóm (đã có sẵn thì xóa ra thêm lại).
2. Trong nhóm gửi `/balance@<username_bot>`; bot trả về `ID nhóm này: -100…`.
3. `npx wrangler secret put TELEGRAM_ALLOWED_GROUP_ID` (giữ dấu `-`).

Báo cáo, nhắc hẹn gửi vào nhóm khi chỉ có một ID được phép. `/login` và Mini App chỉ dùng trong chat riêng. Không dùng chế độ admin ẩn danh.
Tắt: `npx wrangler secret delete TELEGRAM_ALLOWED_GROUP_ID` và xóa bot khỏi nhóm.

### 10.2. Gemini (hiểu câu phức tạp)

> ⚠️ Theo [trang giá của Google](https://ai.google.dev/gemini-api/docs/pricing) (đọc ngày 2026-11-26), gói **miễn phí** dùng nội dung gửi lên để cải thiện sản phẩm; gói trả phí thì không. Key thuộc project đã bật billing sẽ bị tính tiền. Kiểm tra giá và quota trước khi bật.

1. Tạo key tại [Google AI Studio](https://aistudio.google.com/apikey).
2. Thử key bằng câu giả (gọi API thật), cần 3 test pass:
   ```bash
   read -rs "GEMINI_LIVE_KEY?Gemini API key: "; echo
   GEMINI_LIVE_KEY="$GEMINI_LIVE_KEY" npm run check:gemini; unset GEMINI_LIVE_KEY
   ```
3. Trong `wrangler.jsonc`: `AI_ENABLED` = `true`, `GEMINI_MODEL` = tên model còn được hỗ trợ.
4. `npx wrangler secret put GEMINI_API_KEY` → `npm run deploy`.
5. Trong bot: `/settings` → bật **AI (Gemini)**.

AI được gọi khi bộ đọc thường không chắc (số viết bằng chữ, nhiều số tiền, chia tiền, thông báo app không rõ có phải giao dịch không), khi gửi ảnh hóa đơn hoặc tin nhắn thoại, và khi bạn hỏi về chi tiêu (AI chỉ nhận số tổng và tối đa 10 khoản chi lớn, đã che số tài khoản). Khoản do AI đọc luôn chờ bạn bấm **Lưu**. Mọi kiểu dùng chung hạn mức `AI_MAX_REQUESTS_PER_DAY`.

### 10.3. Tự ghi từ thông báo ngân hàng (iPhone)

Khi MB hoặc MoMo báo có biến động, iPhone gửi nội dung thông báo cho bot. Bot đọc số tiền và ghi ngay; thông báo đáng ngờ (trùng tiền với khoản bạn vừa ghi tay, có thể là chuyển giữa ví của bạn) thì hỏi lại. Tin quảng cáo và OTP bị bỏ qua.

Cần iOS 27 trở lên (kiểu kích hoạt “khi nhận được thông báo” của Phím tắt) và đã làm xong mục 8.

1. Áp dụng migration mới (có hai bảng mới): `npm run db:migrate:remote`, rồi `npm run deploy`.
2. Trong chat **riêng** với bot, gửi `/shortcut`. Bot trả về địa chỉ và một mã bí mật, chỉ hiện một lần. Mã chỉ dùng để gửi thông báo, không đọc được dữ liệu.
3. Trên iPhone, mở **Phím tắt → Tự động hoá → Tạo mới**, chọn **khi nhận được thông báo**, chọn app **MB Bank** (làm thêm một cái cho **MoMo**), chọn chạy ngay và tắt thông báo khi chạy.
4. Thêm hành động **Lấy nội dung của URL** (Get Contents of URL):
   - URL: địa chỉ bot đã gửi.
   - Phương thức: `POST`.
   - Header: `Authorization` = `Bearer ` rồi dán mã bí mật.
   - Nội dung yêu cầu: JSON, ba trường `app` (gõ `MB` hoặc `MoMo`), `title` (biến tiêu đề của thông báo), `message` (biến nội dung của thông báo).
5. Dán mã xong thì xóa tin của bot. Thử bằng một khoản nhỏ.

Cách bot xử lý:

- Ví được chọn theo app: MoMo vào ví MoMo, app khác vào ví ngân hàng. Cần có sẵn ví loại tương ứng (Dashboard → Ví), nếu không bot báo thiếu ví.
- Bot đọc bằng quy tắc. Khi không chắc và bạn đã bật AI (`/settings`), bot nhờ Gemini đọc. Nếu vẫn không đọc được, bot gửi lại nguyên văn thông báo (đã che số dài) để bạn nhập tay hoặc xem mẫu.
- Mã OTP bị bỏ qua, không lưu và không gửi đi đâu.
- Cùng một thông báo gửi lại trong 2 phút chỉ tính một lần.
- Thanh toán bằng MoMo mà MoMo lấy tiền từ ngân hàng (ngân hàng báo “…MOMO…CashIn”): ghi là khoản chi ở ví ngân hàng. Thông báo MoMo của cùng khoản bị bỏ qua; nếu MoMo báo trước thì khoản đó được chuyển sang ví ngân hàng.
- `/shortcut` lần nữa tạo mã mới (mã cũ hết hiệu lực). `/shortcut off` tắt hẳn. Mất iPhone thì gửi `/shortcut off`.

### 10.4. Tên miền riêng

Thao tác này thay đổi DNS. Zone phải nằm trên cùng tài khoản Cloudflare.
Dashboard → Workers & Pages → `finance-bot` → Settings → Domains & Routes → thêm Custom Domain. Sau đó đổi `APP_URL`, `npm run deploy`, làm lại bước 8.

### 10.5. GitHub Actions

Nên dùng repo private. `ci.yml` chạy kiểm tra khi push. `deploy.yml` chỉ chạy tay (**tự chạy migration production** rồi deploy); cần repository secrets `CLOUDFLARE_API_TOKEN` (quyền Workers Scripts và D1) và `CLOUDFLARE_ACCOUNT_ID`.

---

## 11. Cập nhật và sao lưu

```bash
npm run check
npx wrangler d1 export finance-bot --remote --output ../finance-backup.sql
npm run db:migrate:remote     # luôn chạy TRƯỚC deploy
npm run deploy
```

- File backup chứa dữ liệu tài chính: giữ ngoài thư mục dự án. Dừng lại nếu một lệnh báo lỗi.
- Sao lưu theo người dùng: `/export` trong bot, hoặc Cài đặt → Tải backup JSON. Khôi phục ở trang Cài đặt (thay toàn bộ dữ liệu hiện tại, tối đa 5000 dòng).
- Lỗi sau deploy: `npx wrangler rollback` (không hoàn tác database; xem `npx wrangler d1 time-travel --help`).
- Không sửa migration đã áp dụng; thêm file mới trong `migrations/`.
- Gói Free giới hạn **10 ms CPU** mỗi request/cron và 50 query D1 mỗi lần chạy; theo dõi ở Worker → Metrics ([giới hạn](https://developers.cloudflare.com/workers/platform/limits/)). Cron phù hợp khoảng 1–2 người dùng.

## 12. Lỗi thường gặp

Xem log trực tiếp: `npx wrangler tail`.

| Triệu chứng                          | Cách xử lý                                                    |
| ------------------------------------ | ------------------------------------------------------------- |
| Health trả 503                       | Chưa chạy `npm run db:migrate:remote`, hoặc sai `database_id` |
| Bot im lặng, log không có request    | Làm lại bước 8; kiểm tra đúng bot                             |
| `last_error_message` có 401          | Chuỗi A ở bước 7 và 8 khác nhau                               |
| `last_error_message` có 503          | Thiếu secret token hoặc webhook secret                        |
| “Chưa được cấp quyền”                | Sai `TELEGRAM_ALLOWED_USER_IDS`                               |
| Đăng nhập lỗi 500                    | `SESSION_SECRET` thiếu hoặc ngắn hơn 32 ký tự                 |
| Mini App báo xác thực không hợp lệ   | Đóng rồi mở lại; kiểm tra token đúng bot                      |
| Link `/login` hoặc nút Dashboard sai | Sửa `APP_URL`, deploy, làm lại bước 8                         |
| Bot không đọc tin thường trong nhóm  | Tắt Group Privacy rồi thêm lại bot                            |
| Menu cũ trên điện thoại              | Gửi `/menu`                                                   |

---

## Dành cho người sửa code

`apps/worker` (bot, API, cron, nghiệp vụ) · `apps/web` (React) · `packages/shared` (tiền, ngày, bộ đọc câu, kiểm tra dữ liệu) · `migrations` · `tests`.

- `npm run check`: format, lint, typecheck, test, build. `npm run format`: định dạng code.
- Chạy trên máy: `cp .dev.vars.example .dev.vars` (**đừng ghi đè** file đang có), điền giá trị, `npm run db:migrate:local && npm run build && npm run dev:worker`. Bot cần URL HTTPS công khai (tunnel) và nên là bot test riêng.
- Smoke test trên server local (ghi dữ liệu thử): `SMOKE_BOT_TOKEN=<token giả trong .dev.vars> node scripts/smoke.mjs`.
