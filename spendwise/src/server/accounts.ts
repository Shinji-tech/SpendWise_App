import { getDb } from "./db";
import { newId } from "./security";
import { ApiError } from "./http";
import { fail, isRealDate } from "./validation";
import { DEFAULT_ACCOUNTS, type Account, type AccountKind, type Transfer } from "@/lib/data";

const KINDS: AccountKind[] = ["cash", "bank", "ewallet"];
const MAX_BALANCE = 100_000_000_000;
const MAX_ACCOUNTS = 20;

type Row = { id: string; name: string; kind: AccountKind; last4: string | null; opening_balance: number };
const toAccount = (r: Row): Account => ({ id: r.id, name: r.name, kind: r.kind, last4: r.last4, opening: r.opening_balance });
const COLS = "id, name, kind, last4, opening_balance";

/** The three accounts every new user starts with (Cash, Vietcombank, MoMo), each at 0đ. */
export function createDefaultAccounts(userId: string) {
  const stmt = getDb().prepare("INSERT INTO accounts (id, user_id, name, kind, last4, opening_balance, created_at, updated_at) VALUES (?,?,?,?,NULL,0,?,?)");
  const now = Date.now();
  DEFAULT_ACCOUNTS.forEach((a, i) => stmt.run(a.id, userId, a.name, a.kind, now + i, now + i));
}

/** Every query filters by user_id: one user can never see or change another's accounts. */
export function listAccounts(userId: string): Account[] {
  return (getDb().prepare(`SELECT ${COLS} FROM accounts WHERE user_id = ? ORDER BY created_at, id`).all(userId) as Row[]).map(toAccount);
}

export function getAccount(userId: string, id: string): Account | null {
  const r = getDb().prepare(`SELECT ${COLS} FROM accounts WHERE id = ? AND user_id = ?`).get(id, userId) as Row | undefined;
  return r ? toAccount(r) : null;
}

export function accountExists(userId: string, id: string): boolean {
  return !!getDb().prepare("SELECT 1 FROM accounts WHERE id = ? AND user_id = ?").get(id, userId);
}

/** The account to use when nothing better is known (the first one the user created). */
export function firstAccountId(userId: string): string | null {
  const r = getDb().prepare("SELECT id FROM accounts WHERE user_id = ? ORDER BY created_at, id LIMIT 1").get(userId) as { id: string } | undefined;
  return r?.id ?? null;
}

/* ---------- validation ---------- */

export type AccountInput = { name: string; kind: AccountKind; last4: string | null; opening: number };

export function parseAccountInput(body: Record<string, unknown>): AccountInput {
  const errors: Record<string, string> = {};
  const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
  if (!name) errors.name = "Enter a name for the account.";
  else if (name.length > 40) errors.name = "Keep the name under 40 characters.";

  const kind = body.kind as AccountKind;
  if (!KINDS.includes(kind)) errors.kind = "Choose cash, bank account or e-wallet.";

  let last4: string | null = null;
  if (body.last4 !== undefined && body.last4 !== null && body.last4 !== "") {
    if (typeof body.last4 !== "string" || !/^\d{4}$/.test(body.last4.trim())) errors.last4 = "Enter just the last 4 digits, or leave it empty.";
    else if (kind === "cash") errors.last4 = "Cash has no account number.";
    else last4 = body.last4.trim();
  }

  const opening = body.opening === undefined || body.opening === null || body.opening === "" ? 0 : body.opening;
  if (typeof opening !== "number" || !Number.isInteger(opening) || opening < 0) errors.opening = "Enter 0 or a positive amount.";
  else if (opening > MAX_BALANCE) errors.opening = "That amount is too large.";

  if (Object.keys(errors).length) fail(errors);
  return { name, kind, last4, opening: opening as number };
}

function assertNameFree(userId: string, name: string, exceptId?: string) {
  const taken = getDb().prepare("SELECT id FROM accounts WHERE user_id = ? AND name = ? COLLATE NOCASE").get(userId, name) as { id: string } | undefined;
  if (taken && taken.id !== exceptId) fail({ name: `You already have an account called ${name}.` });
}

/* ---------- accounts ---------- */

export function createAccount(userId: string, input: AccountInput): Account {
  const db = getDb();
  const count = (db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?").get(userId) as { n: number }).n;
  if (count >= MAX_ACCOUNTS) fail({ name: `You can track up to ${MAX_ACCOUNTS} accounts.` });
  assertNameFree(userId, input.name);
  const id = newId();
  const now = Date.now();
  db.prepare("INSERT INTO accounts (id, user_id, name, kind, last4, opening_balance, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)").run(
    id, userId, input.name, input.kind, input.last4, input.opening, now, now,
  );
  return getAccount(userId, id)!;
}

export function updateAccount(userId: string, id: string, input: AccountInput): Account {
  if (!getAccount(userId, id)) throw new ApiError(404, "Account not found.");
  assertNameFree(userId, input.name, id);
  getDb().prepare("UPDATE accounts SET name = ?, kind = ?, last4 = ?, opening_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
    input.name, input.kind, input.last4, input.opening, Date.now(), id, userId,
  );
  return getAccount(userId, id)!;
}

/** How many transactions (drafts included) and transfers use an account. */
export function accountUsage(userId: string, id: string): { transactions: number; transfers: number } {
  const db = getDb();
  const t = (db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND account = ?").get(userId, id) as { n: number }).n;
  const tr = (db.prepare("SELECT COUNT(*) AS n FROM transfers WHERE user_id = ? AND (from_account = ? OR to_account = ?)").get(userId, id, id) as { n: number }).n;
  return { transactions: t, transfers: tr };
}

/** An account can only be deleted when nothing uses it, so no balance or history is ever lost silently. */
export function deleteAccount(userId: string, id: string): void {
  const acc = getAccount(userId, id);
  if (!acc) throw new ApiError(404, "Account not found.");
  const count = (getDb().prepare("SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?").get(userId) as { n: number }).n;
  if (count <= 1) fail({ account: "You need at least one account." });
  const use = accountUsage(userId, id);
  if (use.transactions || use.transfers) {
    const parts = [
      use.transactions ? `${use.transactions} ${use.transactions === 1 ? "transaction" : "transactions"}` : "",
      use.transfers ? `${use.transfers} ${use.transfers === 1 ? "transfer" : "transfers"}` : "",
    ].filter(Boolean);
    fail({ account: `${acc.name} is used by ${parts.join(" and ")}. Move or delete them first, then delete the account.` });
  }
  getDb().prepare("DELETE FROM accounts WHERE id = ? AND user_id = ?").run(id, userId);
}

/* ---------- transfers ---------- */

type TRow = { id: string; from_account: string; to_account: string; amount: number; date: string; note: string };
const toTransfer = (r: TRow): Transfer => ({ id: r.id, from: r.from_account, to: r.to_account, amount: r.amount, date: r.date, note: r.note });

export function listTransfers(userId: string): Transfer[] {
  return (
    getDb().prepare("SELECT id, from_account, to_account, amount, date, note FROM transfers WHERE user_id = ? ORDER BY date DESC, created_at DESC, id").all(userId) as TRow[]
  ).map(toTransfer);
}

export type TransferInput = { from: string; to: string; amount: number; date: string; note: string };

export function parseTransferInput(userId: string, body: Record<string, unknown>): TransferInput {
  const errors: Record<string, string> = {};
  const from = typeof body.from === "string" ? body.from : "";
  const to = typeof body.to === "string" ? body.to : "";
  if (!from || !accountExists(userId, from)) errors.from = "Choose the account the money comes from.";
  if (!to || !accountExists(userId, to)) errors.to = "Choose the account the money goes to.";
  else if (from && from === to) errors.to = "Choose a different account: a transfer moves money between two accounts.";

  const amount = body.amount;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) errors.amount = "Enter an amount greater than 0.";
  else if (amount > MAX_BALANCE) errors.amount = "That amount is too large.";

  const date = typeof body.date === "string" ? body.date : "";
  if (!isRealDate(date)) errors.date = "Choose a valid date.";
  else {
    const limit = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (date > limit) errors.date = "The date can't be in the future.";
    else if (date < "2000-01-01") errors.date = "Choose a date after 2000.";
  }

  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (note.length > 200) errors.note = "Keep the note under 200 characters.";

  if (Object.keys(errors).length) fail(errors);
  return { from, to, amount: amount as number, date, note };
}

export function createTransfer(userId: string, input: TransferInput): Transfer {
  const id = newId();
  getDb().prepare("INSERT INTO transfers (id, user_id, from_account, to_account, amount, date, note, created_at) VALUES (?,?,?,?,?,?,?,?)").run(
    id, userId, input.from, input.to, input.amount, input.date, input.note, Date.now(),
  );
  return { id, ...input };
}

export function deleteTransfer(userId: string, id: string): void {
  const res = getDb().prepare("DELETE FROM transfers WHERE id = ? AND user_id = ?").run(id, userId);
  if (!res.changes) throw new ApiError(404, "Transfer not found.");
}
