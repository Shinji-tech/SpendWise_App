INSERT INTO categories (id, name, kind, is_active, sort_order)
VALUES
    ('housing', 'Housing', 'expense', TRUE, 10),
    ('utilities', 'Utilities', 'expense', TRUE, 20),
    ('shopping', 'Shopping', 'expense', TRUE, 30),
    ('food', 'Food & drinks', 'expense', TRUE, 40),
    ('transport', 'Transport', 'expense', TRUE, 50),
    ('other', 'Other', 'expense', TRUE, 60),
    ('income', 'Income', 'income', TRUE, 70)
ON CONFLICT (id) DO UPDATE
SET name = EXCLUDED.name,
    kind = EXCLUDED.kind,
    is_active = EXCLUDED.is_active,
    sort_order = EXCLUDED.sort_order;
