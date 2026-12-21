ALTER TABLE transactions
    ADD COLUMN deleted_at TIMESTAMPTZ;

CREATE INDEX transactions_user_active_date_idx
    ON transactions (user_id, transaction_date DESC, created_at DESC, id DESC)
    WHERE deleted_at IS NULL;
