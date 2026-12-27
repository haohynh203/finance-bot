-- Reorganize default categories into a MISA-style parent-child hierarchy (1 level).
-- Safe for existing users: keeps all existing IDs, transactions, budgets, and custom categories intact.

-- Group AI / Hosting / Domain under Tech
UPDATE categories
SET parent_id = (SELECT p.id FROM categories p WHERE p.user_id = categories.user_id AND p.key = 'tech' LIMIT 1),
    updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE key IN ('ai', 'hosting', 'domain')
  AND parent_id IS NULL
  AND EXISTS (SELECT 1 FROM categories p WHERE p.user_id = categories.user_id AND p.key = 'tech');

-- Update parent display names to match the new grouped structure (only if not renamed by user)
UPDATE categories SET name = 'Hóa đơn & Sinh hoạt', updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE key = 'bills' AND name = 'Hóa đơn';
UPDATE categories SET name = 'Giải trí & Hưởng thụ', updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE key = 'entertainment' AND name = 'Giải trí';
UPDATE categories SET name = 'Công nghệ & Dịch vụ', updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE key = 'tech' AND name = 'Công nghệ';

-- Insert new top-level categories missing for existing users
INSERT OR IGNORE INTO categories (id, user_id, parent_id, key, name, kind, icon, color, sort_order, created_at, updated_at)
SELECT lower(hex(randomblob(16))), u.id, NULL, 'relationships', 'Hiếu hỉ / Quan hệ', 'expense', 'heart-handshake', '#f43f5e', 90,
       CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM users u;

INSERT OR IGNORE INTO categories (id, user_id, parent_id, key, name, kind, icon, color, sort_order, created_at, updated_at)
SELECT lower(hex(randomblob(16))), u.id, NULL, 'investment', 'Tiền lãi / Đầu tư', 'income', 'trending-up', '#059669', 140,
       CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM users u;

-- Insert new child categories under existing default parents
INSERT OR IGNORE INTO categories (id, user_id, parent_id, key, name, kind, icon, color, sort_order, created_at, updated_at)
SELECT lower(hex(randomblob(16))), u.id,
       (SELECT p.id FROM categories p WHERE p.user_id = u.id AND p.key = v.parent_key LIMIT 1),
       v.key, v.name, v.kind, v.icon, v.color, v.sort_order,
       CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM users u
JOIN (
  SELECT 'food' AS parent_key, 'food_dining' AS key, 'Ăn tiệm' AS name, 'expense' AS kind, 'utensils-crossed' AS icon, '#fb923c' AS color, 11 AS sort_order
  UNION ALL SELECT 'food', 'food_groceries', 'Đi chợ / Siêu thị', 'expense', 'shopping-basket', '#ea580c', 12
  UNION ALL SELECT 'food', 'food_drinks', 'Cà phê / Trà sữa', 'expense', 'coffee', '#f59e0b', 13
  UNION ALL SELECT 'bills', 'bills_electricity', 'Điện', 'expense', 'zap', '#facc15', 21
  UNION ALL SELECT 'bills', 'bills_water', 'Nước', 'expense', 'droplets', '#38bdf8', 22
  UNION ALL SELECT 'bills', 'bills_internet', 'Internet / 4G', 'expense', 'wifi', '#ca8a04', 23
  UNION ALL SELECT 'transport', 'transport_fuel', 'Xăng xe', 'expense', 'fuel', '#0284c7', 31
  UNION ALL SELECT 'transport', 'transport_ride', 'Taxi / Xe công nghệ', 'expense', 'car-taxi-front', '#38bdf8', 32
  UNION ALL SELECT 'transport', 'transport_parking', 'Gửi xe / Sửa chữa', 'expense', 'wrench', '#0369a1', 33
  UNION ALL SELECT 'housing', 'housing_rent', 'Tiền thuê nhà', 'expense', 'key-round', '#65a30d', 41
  UNION ALL SELECT 'housing', 'housing_homeware', 'Đồ dùng gia đình', 'expense', 'sofa', '#a3e635', 42
  UNION ALL SELECT 'shopping', 'shopping_clothes', 'Quần áo / Giày dép', 'expense', 'shirt', '#db2777', 51
  UNION ALL SELECT 'shopping', 'shopping_personal', 'Chăm sóc cá nhân', 'expense', 'sparkles', '#f472b6', 52
  UNION ALL SELECT 'health', 'health_medical', 'Khám & Thuốc', 'expense', 'pill', '#dc2626', 61
  UNION ALL SELECT 'health', 'health_sport', 'Thể thao / Gym', 'expense', 'dumbbell', '#f87171', 62
  UNION ALL SELECT 'entertainment', 'entertainment_travel', 'Du lịch', 'expense', 'plane', '#c084fc', 76
) v
WHERE EXISTS (SELECT 1 FROM categories p WHERE p.user_id = u.id AND p.key = v.parent_key);

-- Align sort_order of existing default categories so parents and children stay grouped
UPDATE categories SET sort_order = CASE key
  WHEN 'food' THEN 10
  WHEN 'bills' THEN 20
  WHEN 'transport' THEN 30
  WHEN 'housing' THEN 40
  WHEN 'shopping' THEN 50
  WHEN 'health' THEN 60
  WHEN 'education' THEN 70
  WHEN 'entertainment' THEN 75
  WHEN 'tech' THEN 80
  WHEN 'ai' THEN 81
  WHEN 'hosting' THEN 82
  WHEN 'domain' THEN 83
  WHEN 'relationships' THEN 90
  WHEN 'other_expense' THEN 99
  WHEN 'salary' THEN 100
  WHEN 'bonus' THEN 110
  WHEN 'allowance' THEN 120
  WHEN 'freelance' THEN 130
  WHEN 'investment' THEN 140
  WHEN 'gift' THEN 150
  WHEN 'other_income' THEN 199
  ELSE sort_order
END
WHERE key IS NOT NULL;
