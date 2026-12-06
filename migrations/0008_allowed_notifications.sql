-- "Not an ad": notification kinds the owner wants to be asked about instead of skipped.
ALTER TABLE skipped_notifications ADD COLUMN key TEXT NOT NULL DEFAULT '';

CREATE TABLE allowed_notifications (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
