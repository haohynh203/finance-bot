-- Monthly/quarterly/yearly services keep their billing day (31 Jan -> 28 Feb -> 31 Mar).
ALTER TABLE subscriptions ADD COLUMN anchor_day INTEGER CHECK (anchor_day IS NULL OR anchor_day BETWEEN 1 AND 31);
UPDATE subscriptions SET anchor_day = CAST(substr(next_due_date, 9, 2) AS INTEGER);
