-- Debts become a separate book: recording "mượn Hậu 1tr6" no longer moves money between wallets.
-- When real money did go through a wallet (a bank notification), that transaction can be linked to the
-- debt: it then becomes an adjustment (balance unchanged, no longer counted as income or expense).
CREATE TABLE debt_links (
  tx_id TEXT PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  debt_id TEXT NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
  -- NULL: the money of the debt itself; otherwise the repayment it belongs to
  payment_id TEXT REFERENCES debt_payments(id) ON DELETE CASCADE,
  prev_title TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_debt_links_debt ON debt_links(debt_id);
CREATE INDEX idx_debt_links_payment ON debt_links(payment_id);

-- Undo the transfers the old model made (keys debt:<id> and debtpay:<id>), so wallets show real money again.
-- The no-negative trigger is lifted for this one correction: a wallet may go back below zero, as it was.
DROP TRIGGER wallets_no_negative;

UPDATE wallets SET
  balance = balance
    - COALESCE((SELECT SUM(t.wallet_delta) FROM transactions t WHERE t.wallet_id = wallets.id AND t.deleted_at IS NULL
                AND (t.idempotency_key LIKE 'debt:%' OR t.idempotency_key LIKE 'debtpay:%')), 0)
    - COALESCE((SELECT SUM(t.to_wallet_delta) FROM transactions t WHERE t.to_wallet_id = wallets.id AND t.deleted_at IS NULL
                AND (t.idempotency_key LIKE 'debt:%' OR t.idempotency_key LIKE 'debtpay:%')), 0),
  updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE id IN (SELECT wallet_id FROM transactions WHERE deleted_at IS NULL AND (idempotency_key LIKE 'debt:%' OR idempotency_key LIKE 'debtpay:%'))
   OR id IN (SELECT to_wallet_id FROM transactions WHERE deleted_at IS NULL AND (idempotency_key LIKE 'debt:%' OR idempotency_key LIKE 'debtpay:%'));

UPDATE transactions SET
  deleted_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000,
  updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000,
  version = version + 1
WHERE deleted_at IS NULL AND (idempotency_key LIKE 'debt:%' OR idempotency_key LIKE 'debtpay:%');

CREATE TRIGGER wallets_no_negative BEFORE UPDATE OF balance ON wallets
WHEN NEW.balance < 0 AND NEW.allow_negative = 0 AND NEW.balance < OLD.balance
BEGIN
  SELECT RAISE(ABORT, 'INSUFFICIENT_BALANCE');
END;

-- The "Cho vay & nợ" wallet is empty now; hide it.
UPDATE wallets SET archived = 1, updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE balance = 0 AND id IN (SELECT debt_wallet_id FROM user_settings WHERE debt_wallet_id IS NOT NULL);

ALTER TABLE user_settings DROP COLUMN debt_wallet_id;
