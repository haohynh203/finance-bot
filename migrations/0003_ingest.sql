-- Bank/e-wallet notifications forwarded by the phone (iOS Shortcuts): a revocable token per user,
-- and a short-lived fingerprint table so a retried request is not processed twice.
CREATE TABLE ingest_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX idx_ingest_tokens_user ON ingest_tokens(user_id);

CREATE TABLE ingest_events (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, fingerprint)
);
