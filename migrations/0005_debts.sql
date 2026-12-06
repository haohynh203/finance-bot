-- Debts: who owes whom. Money really moves through transfers to/from a dedicated wallet
-- ("Cho vay & nợ"), so balances stay true and income/expense reports are not affected.
CREATE TABLE debts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  person TEXT NOT NULL,
  person_key TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('lent','borrowed')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  paid INTEGER NOT NULL DEFAULT 0 CHECK (paid >= 0),
  due_date TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','settled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (paid <= amount)
);
CREATE INDEX idx_debts_user ON debts(user_id, status, person_key);

CREATE TABLE debt_payments (
  id TEXT PRIMARY KEY,
  debt_id TEXT NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_debt_payments_debt ON debt_payments(debt_id);

ALTER TABLE user_settings ADD COLUMN debt_wallet_id TEXT;
