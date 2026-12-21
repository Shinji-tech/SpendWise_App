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
];

function migrate(db: Database.Database) {
  const current = db.pragma("user_version", { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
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
