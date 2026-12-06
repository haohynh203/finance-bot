-- Finance Bot initial schema (Cloudflare D1 / SQLite)
-- Money columns are INTEGER (VND has no minor unit). Timestamps are epoch ms (UTC).
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  telegram_id INTEGER NOT NULL UNIQUE,
  username TEXT,
  first_name TEXT,
  last_name TEXT,
  language_code TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  currency TEXT NOT NULL DEFAULT 'VND',
  ai_enabled INTEGER NOT NULL DEFAULT 0 CHECK (ai_enabled IN (0,1)),
  daily_report INTEGER NOT NULL DEFAULT 1 CHECK (daily_report IN (0,1)),
  weekly_report INTEGER NOT NULL DEFAULT 1 CHECK (weekly_report IN (0,1)),
  monthly_report INTEGER NOT NULL DEFAULT 1 CHECK (monthly_report IN (0,1)),
  report_hour INTEGER NOT NULL DEFAULT 21 CHECK (report_hour BETWEEN 0 AND 23),
  reminder_hour INTEGER NOT NULL DEFAULT 8 CHECK (reminder_hour BETWEEN 0 AND 23),
  budget_alerts INTEGER NOT NULL DEFAULT 1 CHECK (budget_alerts IN (0,1)),
  subscription_reminders INTEGER NOT NULL DEFAULT 1 CHECK (subscription_reminders IN (0,1)),
  theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('system','light','dark')),
  default_wallet_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE wallets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('cash','bank','ewallet','savings','other')),
  icon TEXT NOT NULL DEFAULT 'wallet',
  color TEXT NOT NULL DEFAULT '#6366f1',
  currency TEXT NOT NULL DEFAULT 'VND',
  initial_balance INTEGER NOT NULL DEFAULT 0,
  balance INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  include_in_total INTEGER NOT NULL DEFAULT 1 CHECK (include_in_total IN (0,1)),
  allow_negative INTEGER NOT NULL DEFAULT 1 CHECK (allow_negative IN (0,1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, name)
);
CREATE INDEX idx_wallets_user ON wallets(user_id, archived);

-- Ledger guard: a wallet configured as non-negative can never go below zero.
-- Raising inside a D1 batch rolls back the whole batch (atomic).
CREATE TRIGGER wallets_no_negative BEFORE UPDATE OF balance ON wallets
WHEN NEW.balance < 0 AND NEW.allow_negative = 0 AND NEW.balance < OLD.balance
BEGIN
  SELECT RAISE(ABORT, 'INSUFFICIENT_BALANCE');
END;

CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  key TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('income','expense')),
  icon TEXT NOT NULL DEFAULT 'tag',
  color TEXT NOT NULL DEFAULT '#94a3b8',
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, kind, name),
  UNIQUE (user_id, key)
);
CREATE INDEX idx_categories_user ON categories(user_id, kind);

CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  wallet_id TEXT NOT NULL REFERENCES wallets(id),
  to_wallet_id TEXT REFERENCES wallets(id),
  type TEXT NOT NULL CHECK (type IN ('income','expense','transfer','adjustment','refund')),
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'VND',
  -- Effect applied to wallet balances; reversing = subtracting these exact values.
  wallet_delta INTEGER NOT NULL,
  to_wallet_delta INTEGER NOT NULL DEFAULT 0,
  category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  note TEXT,
  occurred_at INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'web',
  idempotency_key TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((type = 'transfer') = (to_wallet_id IS NOT NULL)),
  CHECK (to_wallet_id IS NULL OR to_wallet_id <> wallet_id),
  CHECK (type = 'adjustment' OR amount > 0),
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX idx_tx_user_time ON transactions(user_id, deleted_at, occurred_at DESC);
CREATE INDEX idx_tx_wallet ON transactions(wallet_id, occurred_at DESC);
CREATE INDEX idx_tx_to_wallet ON transactions(to_wallet_id);
CREATE INDEX idx_tx_category ON transactions(user_id, category_id, occurred_at);

CREATE TABLE transaction_tags (
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (transaction_id, tag)
);
CREATE INDEX idx_tags_user ON transaction_tags(user_id, tag);

CREATE TABLE budgets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category_id TEXT REFERENCES categories(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  period TEXT NOT NULL CHECK (period IN ('monthly','custom')),
  start_date TEXT,
  end_date TEXT,
  alert_thresholds TEXT NOT NULL DEFAULT '[50,80,100]',
  alerts_enabled INTEGER NOT NULL DEFAULT 1 CHECK (alerts_enabled IN (0,1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (period = 'monthly' OR (start_date IS NOT NULL AND end_date IS NOT NULL AND start_date <= end_date))
);
CREATE INDEX idx_budgets_user ON budgets(user_id, archived);

-- One row per (budget, period, threshold) → an alert can never be sent twice.
CREATE TABLE budget_alerts (
  id TEXT PRIMARY KEY,
  budget_id TEXT NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period_key TEXT NOT NULL,
  threshold INTEGER NOT NULL,
  spent INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (budget_id, period_key, threshold)
);

CREATE TABLE saving_goals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target_amount INTEGER NOT NULL CHECK (target_amount > 0),
  saved_amount INTEGER NOT NULL DEFAULT 0 CHECK (saved_amount >= 0),
  start_date TEXT NOT NULL,
  deadline TEXT,
  icon TEXT NOT NULL DEFAULT 'piggy-bank',
  color TEXT NOT NULL DEFAULT '#10b981',
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','archived')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_goals_user ON saving_goals(user_id, status);

CREATE TABLE saving_contributions (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES saving_goals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount <> 0),
  note TEXT,
  idempotency_key TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX idx_contrib_goal ON saving_contributions(goal_id, created_at DESC);

CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'VND',
  cycle TEXT NOT NULL CHECK (cycle IN ('weekly','monthly','quarterly','yearly','custom')),
  custom_days INTEGER CHECK (custom_days IS NULL OR custom_days > 0),
  next_due_date TEXT NOT NULL,
  wallet_id TEXT REFERENCES wallets(id) ON DELETE SET NULL,
  category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  auto_record INTEGER NOT NULL DEFAULT 0 CHECK (auto_record IN (0,1)),
  reminder_days TEXT NOT NULL DEFAULT '[7,3,1,0]',
  manage_url TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','cancelled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (cycle <> 'custom' OR custom_days IS NOT NULL)
);
CREATE INDEX idx_subs_due ON subscriptions(status, next_due_date);
CREATE INDEX idx_subs_user ON subscriptions(user_id, status);

CREATE TABLE subscription_payments (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('paid','skipped')),
  amount INTEGER NOT NULL,
  transaction_id TEXT REFERENCES transactions(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (subscription_id, due_date)
);

CREATE TABLE reminders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref_id TEXT,
  remind_on TEXT NOT NULL,
  message TEXT NOT NULL,
  sent_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_reminders_due ON reminders(sent_at, remind_on);

-- Notification log doubles as the "exactly once" ledger for cron jobs (dedupe_key).
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  read_at INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX idx_notif_user ON notifications(user_id, created_at DESC);

CREATE TABLE telegram_sessions (
  chat_id INTEGER PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  state TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE processed_updates (
  update_id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','done')),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_processed_created ON processed_updates(created_at);

CREATE TABLE pending_transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payload TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','cancelled')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_pending_user ON pending_transactions(user_id, status);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  source TEXT,
  request_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_audit_entity ON audit_logs(user_id, entity, entity_id, created_at DESC);

CREATE TABLE ai_usage (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  model TEXT NOT NULL,
  purpose TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  cached INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_ai_usage_user_day ON ai_usage(user_id, day);

CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Additional infrastructure tables (see docs/ARCHITECTURE.md §Database)
CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY,               -- HMAC(SESSION_SECRET, token); raw token never stored
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('session','login_link')),
  client TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_auth_user ON auth_sessions(user_id);
CREATE INDEX idx_auth_expires ON auth_sessions(expires_at);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_end INTEGER NOT NULL
);

CREATE TABLE idempotency_keys (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER,
  response TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE ai_cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
