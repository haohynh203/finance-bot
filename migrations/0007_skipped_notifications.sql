-- Notifications the bot chose not to act on (ads, system notices), kept briefly so /skipped can show them.
CREATE TABLE skipped_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_skipped_notifications_user ON skipped_notifications(user_id, created_at);
