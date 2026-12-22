import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { DB_PATH } from "./config";

/**
 * Ordered, append-only migrations. The database remembers how many have run
 * (PRAGMA user_version), so adding a schema change = pushing a new string here.
 */
const MIGRATIONS: string[] = [
  /* 1 — initial schema */ `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );

  -- One row per logged-in browser. Only a SHA-256 of the cookie token is stored,
  -- so a leaked database can't be used to hijack sessions.
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX idx_sessions_user ON sessions(user_id);

  CREATE TABLE password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    used_at    INTEGER
  );

  CREATE TABLE transactions (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type         TEXT NOT NULL CHECK (type IN ('income','expense')),
    title        TEXT NOT NULL,
    note         TEXT NOT NULL DEFAULT '',
    amount       INTEGER NOT NULL CHECK (amount > 0),       -- whole dong, never a float
    date         TEXT NOT NULL,                             -- YYYY-MM-DD (no timezone surprises)
    category     TEXT NOT NULL CHECK (category IN ('housing','utilities','shopping','food','transport','other','income')),
    account      TEXT NOT NULL CHECK (account IN ('cash','momo','vietcombank')),
    status       TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','needs_review','processing')),
    receipt_name TEXT,
    receipt_size INTEGER,
    receipt_kind TEXT CHECK (receipt_kind IN ('image','pdf')),
    receipt_file TEXT,                                      -- stored file name; NULL = metadata only
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );
  CREATE INDEX idx_transactions_user_date ON transactions(user_id, date DESC);
  `,

  /* 2 — what was printed on a receipt: address, time, number, totals and line items */ `
  ALTER TABLE transactions ADD COLUMN merchant_address TEXT;
  ALTER TABLE transactions ADD COLUMN receipt_time     TEXT;     -- HH:MM
  ALTER TABLE transactions ADD COLUMN receipt_number   TEXT;
  ALTER TABLE transactions ADD COLUMN subtotal         INTEGER;  -- whole dong; NULL = not on the receipt
  ALTER TABLE transactions ADD COLUMN tax              INTEGER;
  ALTER TABLE transactions ADD COLUMN discount         INTEGER;

  CREATE TABLE transaction_items (
    id             TEXT PRIMARY KEY,
    transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position       INTEGER NOT NULL,
    name           TEXT NOT NULL,
    quantity       REAL NOT NULL CHECK (quantity > 0),
    unit_price     INTEGER,
    item_total     INTEGER NOT NULL CHECK (item_total >= 0)
  );
  CREATE INDEX idx_items_transaction ON transaction_items(transaction_id);
  `,

  /* 3 — what the receipt reader was unsure about (JSON list), kept on drafts until they are confirmed */ `
  ALTER TABLE transactions ADD COLUMN review_flags TEXT;
  `,

  /* 4 — monthly budgets: one limit per category per user (category is plain text so custom categories can be budgeted later) */ `
  CREATE TABLE budgets (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category     TEXT NOT NULL,
    limit_amount INTEGER NOT NULL CHECK (limit_amount > 0),   -- whole dong per month
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    UNIQUE (user_id, category)
  );
  `,

  /* 5 — saving goals and the savings added to them. Savings are earmarks, not transactions: they never change a balance. */ `
  CREATE TABLE goals (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    target_amount INTEGER NOT NULL CHECK (target_amount > 0),
    deadline      TEXT NOT NULL,                 -- YYYY-MM-DD
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );
  CREATE INDEX goals_user ON goals(user_id);
  CREATE TABLE goal_contributions (
    id         TEXT PRIMARY KEY,
    goal_id    TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount     INTEGER NOT NULL CHECK (amount > 0),
    date       TEXT NOT NULL,                    -- YYYY-MM-DD
    note       TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX goal_contributions_goal ON goal_contributions(goal_id);
  `,
  /* 6 — accounts you can add to, and transfers between them. The transactions table is rebuilt (see migrate()) so that
        `account` and `category` are plain text instead of fixed lists: custom accounts and categories can then be stored. */ `
  CREATE TABLE accounts (
    id              TEXT NOT NULL,                 -- 'cash' / 'momo' / 'vietcombank' for the built-in ones, a random id for new ones
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name            TEXT NOT NULL COLLATE NOCASE,
    kind            TEXT NOT NULL CHECK (kind IN ('cash','bank','ewallet')),
    last4           TEXT,                          -- last four digits only, never a full account number
    opening_balance INTEGER NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, name)
  );

  -- Every existing user gets the three accounts the app always had, with a 0đ starting balance (what it assumed before).
  INSERT INTO accounts (id, user_id, name, kind, last4, opening_balance, created_at, updated_at)
    SELECT 'cash', id, 'Cash', 'cash', NULL, 0, created_at, created_at FROM users;
  INSERT INTO accounts (id, user_id, name, kind, last4, opening_balance, created_at, updated_at)
    SELECT 'vietcombank', id, 'Vietcombank', 'bank', NULL, 0, created_at + 1, created_at + 1 FROM users;
  INSERT INTO accounts (id, user_id, name, kind, last4, opening_balance, created_at, updated_at)
    SELECT 'momo', id, 'MoMo', 'ewallet', NULL, 0, created_at + 2, created_at + 2 FROM users;

  -- Money moved between your own accounts. Not income, not an expense: it never appears in transactions, budgets or analytics.
  CREATE TABLE transfers (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    from_account TEXT NOT NULL,
    to_account   TEXT NOT NULL,
    amount       INTEGER NOT NULL CHECK (amount > 0),
    date         TEXT NOT NULL,                    -- YYYY-MM-DD
    note         TEXT NOT NULL DEFAULT '',
    created_at   INTEGER NOT NULL,
    CHECK (from_account <> to_account)
  );
  CREATE INDEX transfers_user_date ON transfers(user_id, date DESC);

  CREATE TABLE transactions_new (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type             TEXT NOT NULL CHECK (type IN ('income','expense')),
    title            TEXT NOT NULL,
    note             TEXT NOT NULL DEFAULT '',
    amount           INTEGER NOT NULL CHECK (amount > 0),
    date             TEXT NOT NULL,
    category         TEXT NOT NULL,
    account          TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','needs_review','processing')),
    receipt_name     TEXT,
    receipt_size     INTEGER,
    receipt_kind     TEXT CHECK (receipt_kind IN ('image','pdf')),
    receipt_file     TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    merchant_address TEXT,
    receipt_time     TEXT,
    receipt_number   TEXT,
    subtotal         INTEGER,
    tax              INTEGER,
    discount         INTEGER,
    review_flags     TEXT
  );
  INSERT INTO transactions_new
    (id, user_id, type, title, note, amount, date, category, account, status, receipt_name, receipt_size, receipt_kind,
     receipt_file, created_at, updated_at, merchant_address, receipt_time, receipt_number, subtotal, tax, discount, review_flags)
    SELECT id, user_id, type, title, note, amount, date, category, account, status, receipt_name, receipt_size, receipt_kind,
     receipt_file, created_at, updated_at, merchant_address, receipt_time, receipt_number, subtotal, tax, discount, review_flags
    FROM transactions;
  DROP TABLE transactions;
  ALTER TABLE transactions_new RENAME TO transactions;
  CREATE INDEX idx_transactions_user_date ON transactions(user_id, date DESC);
  `,
  /* 7 — your own categories (add, rename, change icon, merge) and profile preferences.
        Every existing user gets the built-in categories under the same ids the transactions already use. */ `
  CREATE TABLE categories (
    id         TEXT NOT NULL,                   -- 'food', 'transport', ... for the built-in ones, a random id for new ones
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL COLLATE NOCASE,
    type       TEXT NOT NULL CHECK (type IN ('expense','income')),
    icon       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, name)
  );
  INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) SELECT 'food',      id, 'Food & drinks', 'expense', 'coffee', created_at,     created_at     FROM users;
  INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) SELECT 'transport', id, 'Transport',     'expense', 'car',    created_at + 1, created_at + 1 FROM users;
  INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) SELECT 'shopping',  id, 'Shopping',      'expense', 'bag',    created_at + 2, created_at + 2 FROM users;
  INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) SELECT 'utilities', id, 'Utilities',     'expense', 'bolt',   created_at + 3, created_at + 3 FROM users;
  INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) SELECT 'housing',   id, 'Housing',       'expense', 'home',   created_at + 4, created_at + 4 FROM users;
  INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) SELECT 'other',     id, 'Other',         'expense', 'dots',   created_at + 5, created_at + 5 FROM users;
  INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) SELECT 'income',    id, 'Income',        'income',  'income', created_at + 6, created_at + 6 FROM users;

  ALTER TABLE users ADD COLUMN currency TEXT NOT NULL DEFAULT 'VND';
  ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT 'en';
  `,
];

function migrate(db: Database.Database) {
  const current = db.pragma("user_version", { simple: true }) as number;
  if (current >= MIGRATIONS.length) return;
  // Rebuilding a table (migration 6) must not cascade-delete the rows that point at it (receipt line items),
  // so foreign keys are switched off while migrating and checked afterwards. The pragma can't change inside a transaction.
  db.pragma("foreign_keys = OFF");
  try {
    for (let v = current; v < MIGRATIONS.length; v++) {
      db.transaction(() => {
        db.exec(MIGRATIONS[v]);
        const broken = db.pragma("foreign_key_check") as unknown[];
        if (broken.length) throw new Error(`Migration ${v + 1} left ${broken.length} broken foreign key(s).`);
        db.pragma(`user_version = ${v + 1}`);
      })();
    }
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

function open(): Database.Database {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

// One connection per server process; cached on globalThis so dev hot-reload doesn't open more.
const g = globalThis as unknown as { __spendwiseDb?: Database.Database };

export function getDb(): Database.Database {
  return (g.__spendwiseDb ??= open());
}
