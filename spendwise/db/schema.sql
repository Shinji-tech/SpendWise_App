-- SpendWise database schema (PostgreSQL). GENERATED from src/server/schema.ts: edit that file, not this one.
-- You normally don't need to run this: the app creates and updates the tables by itself.
-- To do it by hand instead, paste everything below into Supabase > SQL Editor and run it once.

CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at BIGINT NOT NULL);

-- ===== migration 1 =====
CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    currency      TEXT NOT NULL DEFAULT 'VND',
    language      TEXT NOT NULL DEFAULT 'en',
    created_at    BIGINT NOT NULL
  );
  CREATE UNIQUE INDEX users_email_lower ON users (lower(email));

  -- One row per logged-in browser. Only a SHA-256 of the cookie token is stored,
  -- so a leaked database can't be used to hijack sessions.
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL
  );
  CREATE INDEX idx_sessions_user ON sessions(user_id);

  CREATE TABLE password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL,
    used_at    BIGINT
  );
  CREATE INDEX idx_password_resets_user ON password_resets(user_id);

  CREATE TABLE transactions (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type             TEXT NOT NULL CHECK (type IN ('income','expense')),
    title            TEXT NOT NULL,
    note             TEXT NOT NULL DEFAULT '',
    amount           BIGINT NOT NULL CHECK (amount > 0),
    date             TEXT NOT NULL,
    category         TEXT NOT NULL,
    account          TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','needs_review','processing')),
    receipt_name     TEXT,
    receipt_size     BIGINT,
    receipt_kind     TEXT CHECK (receipt_kind IN ('image','pdf')),
    receipt_file     TEXT,                      -- stored object name; NULL = metadata only
    created_at       BIGINT NOT NULL,
    updated_at       BIGINT NOT NULL,
    merchant_address TEXT,
    receipt_time     TEXT,
    receipt_number   TEXT,
    subtotal         BIGINT,
    tax              BIGINT,
    discount         BIGINT,
    review_flags     TEXT
  );
  CREATE INDEX idx_transactions_user_date ON transactions(user_id, date DESC);

  CREATE TABLE transaction_items (
    id             TEXT PRIMARY KEY,
    transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position       INTEGER NOT NULL,
    name           TEXT NOT NULL,
    quantity       DOUBLE PRECISION NOT NULL CHECK (quantity > 0),
    unit_price     BIGINT,
    item_total     BIGINT NOT NULL CHECK (item_total >= 0)
  );
  CREATE INDEX idx_items_transaction ON transaction_items(transaction_id);

  CREATE TABLE budgets (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category     TEXT NOT NULL,
    limit_amount BIGINT NOT NULL CHECK (limit_amount > 0),
    created_at   BIGINT NOT NULL,
    updated_at   BIGINT NOT NULL,
    UNIQUE (user_id, category)
  );

  CREATE TABLE goals (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    target_amount BIGINT NOT NULL CHECK (target_amount > 0),
    deadline      TEXT NOT NULL,
    created_at    BIGINT NOT NULL,
    updated_at    BIGINT NOT NULL
  );
  CREATE INDEX goals_user ON goals(user_id);

  CREATE TABLE goal_contributions (
    id         TEXT PRIMARY KEY,
    goal_id    TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount     BIGINT NOT NULL CHECK (amount > 0),
    date       TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL
  );
  CREATE INDEX goal_contributions_goal ON goal_contributions(goal_id);

  CREATE TABLE accounts (
    id              TEXT NOT NULL,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('cash','bank','ewallet')),
    last4           TEXT,
    opening_balance BIGINT NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
    created_at      BIGINT NOT NULL,
    updated_at      BIGINT NOT NULL,
    PRIMARY KEY (user_id, id)
  );
  CREATE UNIQUE INDEX accounts_user_name ON accounts (user_id, lower(name));

  CREATE TABLE transfers (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    from_account TEXT NOT NULL,
    to_account   TEXT NOT NULL,
    amount       BIGINT NOT NULL CHECK (amount > 0),
    date         TEXT NOT NULL,
    note         TEXT NOT NULL DEFAULT '',
    created_at   BIGINT NOT NULL,
    CHECK (from_account <> to_account)
  );
  CREATE INDEX transfers_user_date ON transfers(user_id, date DESC);

  CREATE TABLE categories (
    id         TEXT NOT NULL,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    type       TEXT NOT NULL CHECK (type IN ('expense','income')),
    icon       TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, id)
  );
  CREATE UNIQUE INDEX categories_user_name ON categories (user_id, lower(name));

  -- Attempt counters for the rate limits. They live in the database (not in memory) so they work
  -- when the app runs on several short-lived servers, as on Vercel.
  CREATE TABLE rate_limits (
    key      TEXT PRIMARY KEY,
    count    INTEGER NOT NULL,
    reset_at BIGINT NOT NULL
  );

  ALTER TABLE users              ENABLE ROW LEVEL SECURITY;
  ALTER TABLE sessions           ENABLE ROW LEVEL SECURITY;
  ALTER TABLE password_resets    ENABLE ROW LEVEL SECURITY;
  ALTER TABLE transactions       ENABLE ROW LEVEL SECURITY;
  ALTER TABLE transaction_items  ENABLE ROW LEVEL SECURITY;
  ALTER TABLE budgets            ENABLE ROW LEVEL SECURITY;
  ALTER TABLE goals              ENABLE ROW LEVEL SECURITY;
  ALTER TABLE goal_contributions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE accounts           ENABLE ROW LEVEL SECURITY;
  ALTER TABLE transfers          ENABLE ROW LEVEL SECURITY;
  ALTER TABLE categories         ENABLE ROW LEVEL SECURITY;
  ALTER TABLE rate_limits        ENABLE ROW LEVEL SECURITY;
INSERT INTO schema_migrations (version, applied_at) VALUES (1, (extract(epoch from now()) * 1000)::bigint);

-- ===== migration 2 =====
ALTER TABLE transactions       ALTER COLUMN date     TYPE DATE USING date::date;
  ALTER TABLE transfers          ALTER COLUMN date     TYPE DATE USING date::date;
  ALTER TABLE goal_contributions ALTER COLUMN date     TYPE DATE USING date::date;
  ALTER TABLE goals              ALTER COLUMN deadline TYPE DATE USING deadline::date;
  ALTER TABLE transactions       ALTER COLUMN review_flags TYPE JSONB USING review_flags::jsonb;

  -- (user_id, id) is the primary key of accounts and categories, so a link must carry both columns:
  -- that is also what stops one user's records from pointing at another user's category.
  ALTER TABLE transactions ADD CONSTRAINT transactions_category_fk FOREIGN KEY (user_id, category)     REFERENCES categories (user_id, id);
  ALTER TABLE transactions ADD CONSTRAINT transactions_account_fk  FOREIGN KEY (user_id, account)      REFERENCES accounts   (user_id, id);
  ALTER TABLE budgets      ADD CONSTRAINT budgets_category_fk      FOREIGN KEY (user_id, category)     REFERENCES categories (user_id, id);
  ALTER TABLE transfers    ADD CONSTRAINT transfers_from_fk        FOREIGN KEY (user_id, from_account) REFERENCES accounts   (user_id, id);
  ALTER TABLE transfers    ADD CONSTRAINT transfers_to_fk          FOREIGN KEY (user_id, to_account)   REFERENCES accounts   (user_id, id);

  -- Postgres does not index the "child" side of a foreign key by itself; these keep deleting an account fast.
  CREATE INDEX idx_items_user          ON transaction_items (user_id);
  CREATE INDEX idx_contributions_user  ON goal_contributions (user_id);
  CREATE INDEX idx_transactions_category ON transactions (user_id, category);
  CREATE INDEX idx_transactions_account  ON transactions (user_id, account);
INSERT INTO schema_migrations (version, applied_at) VALUES (2, (extract(epoch from now()) * 1000)::bigint);
