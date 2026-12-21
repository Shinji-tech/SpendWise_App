CREATE TABLE users (
    id UUID PRIMARY KEY,
    name VARCHAR(100) NOT NULL CHECK (length(btrim(name)) >= 2),
    email VARCHAR(254) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    default_currency CHAR(3) NOT NULL DEFAULT 'VND' CHECK (default_currency = 'VND'),
    timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (email = lower(email) AND email = btrim(email))
);

CREATE TABLE categories (
    id TEXT PRIMARY KEY,
    name VARCHAR(80) NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order SMALLINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sessions (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    expires_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE password_reset_tokens (
    token_hash CHAR(64) PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE accounts (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id UUID NOT NULL,
    name VARCHAR(80) NOT NULL CHECK (length(btrim(name)) > 0),
    type TEXT NOT NULL CHECK (type IN ('cash', 'wallet', 'bank')),
    currency CHAR(3) NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
    opening_balance_minor BIGINT NOT NULL DEFAULT 0 CHECK (opening_balance_minor >= 0),
    archived_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, id, currency)
);

CREATE TABLE budgets (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id UUID NOT NULL,
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    currency CHAR(3) NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, period_start),
    CHECK (period_end >= period_start)
);

CREATE TABLE budget_categories (
    user_id UUID NOT NULL,
    budget_id UUID NOT NULL,
    category_id TEXT NOT NULL REFERENCES categories(id),
    limit_minor BIGINT NOT NULL CHECK (limit_minor >= 0),
    PRIMARY KEY (user_id, budget_id, category_id),
    FOREIGN KEY (user_id, budget_id) REFERENCES budgets(user_id, id) ON DELETE CASCADE,
    CHECK (category_id <> 'income')
);

CREATE TABLE goals (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id UUID NOT NULL,
    name VARCHAR(120) NOT NULL CHECK (length(btrim(name)) > 0),
    saved_minor BIGINT NOT NULL DEFAULT 0 CHECK (saved_minor >= 0),
    target_minor BIGINT NOT NULL CHECK (target_minor > 0),
    currency CHAR(3) NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
    due_date DATE NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, id)
);

CREATE TABLE receipts (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id UUID NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    original_name VARCHAR(255) NOT NULL,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'application/pdf')),
    file_size BIGINT NOT NULL CHECK (file_size > 0 AND file_size <= 10485760),
    sha256 CHAR(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    status TEXT NOT NULL DEFAULT 'uploaded'
        CHECK (status IN ('uploaded', 'processing', 'review_required', 'failed', 'attached')),
    upload_idempotency_key UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, upload_idempotency_key)
);

CREATE TABLE receipt_ocr_runs (
    user_id UUID NOT NULL,
    id UUID NOT NULL,
    receipt_id UUID NOT NULL,
    schema_version TEXT NOT NULL,
    engine_name TEXT NOT NULL,
    engine_version TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
    result JSONB,
    error_code TEXT,
    processing_ms INTEGER CHECK (processing_ms IS NULL OR processing_ms >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, id),
    FOREIGN KEY (user_id, receipt_id) REFERENCES receipts(user_id, id) ON DELETE CASCADE,
    CHECK (result IS NULL OR jsonb_typeof(result) = 'object')
);

CREATE TABLE receipt_items (
    user_id UUID NOT NULL,
    receipt_id UUID NOT NULL,
    line_number INTEGER NOT NULL CHECK (line_number > 0),
    item_name TEXT NOT NULL CHECK (length(btrim(item_name)) > 0),
    quantity NUMERIC(12, 3) CHECK (quantity IS NULL OR quantity >= 0),
    unit_price_minor BIGINT CHECK (unit_price_minor IS NULL OR unit_price_minor >= 0),
    item_total_minor BIGINT CHECK (item_total_minor IS NULL OR item_total_minor >= 0),
    confidence NUMERIC(5, 4) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
    PRIMARY KEY (user_id, receipt_id, line_number),
    FOREIGN KEY (user_id, receipt_id) REFERENCES receipts(user_id, id) ON DELETE CASCADE
);

CREATE TABLE transactions (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id UUID NOT NULL,
    account_id UUID NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
    title VARCHAR(120) NOT NULL CHECK (length(btrim(title)) >= 2),
    note TEXT NOT NULL DEFAULT '',
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
    currency CHAR(3) NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
    transaction_date DATE NOT NULL,
    category_id TEXT NOT NULL REFERENCES categories(id),
    status TEXT NOT NULL DEFAULT 'confirmed'
        CHECK (status IN ('confirmed', 'needs_review', 'processing')),
    receipt_id UUID,
    idempotency_key UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, id),
    FOREIGN KEY (user_id, account_id, currency)
        REFERENCES accounts(user_id, id, currency),
    FOREIGN KEY (user_id, receipt_id)
        REFERENCES receipts(user_id, id),
    UNIQUE (user_id, idempotency_key),
    CHECK (
        (type = 'income' AND category_id = 'income') OR
        (type = 'expense' AND category_id <> 'income')
    )
);

CREATE UNIQUE INDEX transactions_user_receipt_unique
    ON transactions (user_id, receipt_id)
    WHERE receipt_id IS NOT NULL;

CREATE INDEX sessions_user_expiry_idx ON sessions (user_id, expires_at);
CREATE INDEX sessions_expiry_idx ON sessions (expires_at) WHERE revoked_at IS NULL;
CREATE INDEX password_reset_tokens_user_created_idx ON password_reset_tokens (user_id, created_at DESC);
CREATE INDEX password_reset_tokens_expiry_idx
    ON password_reset_tokens (expires_at)
    WHERE used_at IS NULL;
CREATE INDEX accounts_user_archived_idx ON accounts (user_id, archived_at, created_at);
CREATE INDEX transactions_user_date_idx
    ON transactions (user_id, transaction_date DESC, created_at DESC, id DESC);
CREATE INDEX transactions_user_account_date_idx
    ON transactions (user_id, account_id, transaction_date DESC);
CREATE INDEX transactions_user_category_date_idx
    ON transactions (user_id, category_id, transaction_date DESC);
CREATE INDEX transactions_confirmed_user_date_idx
    ON transactions (user_id, transaction_date DESC)
    WHERE status = 'confirmed';
CREATE INDEX budgets_user_period_idx ON budgets (user_id, period_start DESC);
CREATE INDEX goals_user_status_idx ON goals (user_id, status);
CREATE INDEX receipts_user_created_idx ON receipts (user_id, created_at DESC);
CREATE INDEX receipt_ocr_runs_receipt_created_idx
    ON receipt_ocr_runs (user_id, receipt_id, created_at DESC);
