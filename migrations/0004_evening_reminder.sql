-- Evening nudge when nothing was recorded today; on by default, switchable in settings.
ALTER TABLE user_settings ADD COLUMN evening_reminder INTEGER NOT NULL DEFAULT 1 CHECK (evening_reminder IN (0,1));
