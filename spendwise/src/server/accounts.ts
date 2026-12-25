import { db, type Db } from "./db";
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
export async function createDefaultAccounts(userId: string, q: Db = db) {
  const now = Date.now();
  for (const [i, a] of DEFAULT_ACCOUNTS.entries()) {
    await q.run("INSERT INTO accounts (id, user_id, name, kind, last4, opening_balance, created_at, updated_at) VALUES (?,?,?,?,NULL,0,?,?)", [a.id, userId, a.name, a.kind, now + i, now + i]);
  }
}

/** Every query filters by user_id: one user can never see or change another's accounts. */
export async function listAccounts(userId: string): Promise<Account[]> {
  return (await db.all<Row>(`SELECT ${COLS} FROM accounts WHERE user_id = ? ORDER BY created_at, id`, [userId])).map(toAccount);
}

export async function getAccount(userId: string, id: string): Promise<Account | null> {
  const r = await db.get<Row>(`SELECT ${COLS} FROM accounts WHERE id = ? AND user_id = ?`, [id, userId]);
  return r ? toAccount(r) : null;
}

export async function accountExists(userId: string, id: string): Promise<boolean> {
  return !!(await db.get("SELECT 1 AS x FROM accounts WHERE id = ? AND user_id = ?", [id, userId]));
}

/** The account to use when nothing better is known (the first one the user created). */
export async function firstAccountId(userId: string): Promise<string | null> {
  const r = await db.get<{ id: string }>("SELECT id FROM accounts WHERE user_id = ? ORDER BY created_at, id LIMIT 1", [userId]);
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

async function assertNameFree(userId: string, name: string, exceptId?: string) {
  const taken = await db.get<{ id: string }>("SELECT id FROM accounts WHERE user_id = ? AND lower(name) = lower(?)", [userId, name]);
  if (taken && taken.id !== exceptId) fail({ name: `You already have an account called ${name}.` });
}

/* ---------- accounts ---------- */

export async function createAccount(userId: string, input: AccountInput): Promise<Account> {
  const count = (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?", [userId]))!.n;
  if (count >= MAX_ACCOUNTS) fail({ name: `You can track up to ${MAX_ACCOUNTS} accounts.` });
  await assertNameFree(userId, input.name);
  const id = newId();
  const now = Date.now();
  await db.run("INSERT INTO accounts (id, user_id, name, kind, last4, opening_balance, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)", [
    id, userId, input.name, input.kind, input.last4, input.opening, now, now,
  ]);
  return (await getAccount(userId, id))!;
}

export async function updateAccount(userId: string, id: string, input: AccountInput): Promise<Account> {
  if (!(await getAccount(userId, id))) throw new ApiError(404, "Account not found.");
  await assertNameFree(userId, input.name, id);
  await db.run("UPDATE accounts SET name = ?, kind = ?, last4 = ?, opening_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?", [
    input.name, input.kind, input.last4, input.opening, Date.now(), id, userId,
  ]);
  return (await getAccount(userId, id))!;
}

/** How many transactions (drafts included) and transfers use an account. */
export async function accountUsage(userId: string, id: string): Promise<{ transactions: number; transfers: number }> {
  const t = (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND account = ?", [userId, id]))!.n;
  const tr = (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM transfers WHERE user_id = ? AND (from_account = ? OR to_account = ?)", [userId, id, id]))!.n;
  return { transactions: t, transfers: tr };
}

/** An account can only be deleted when nothing uses it, so no balance or history is ever lost silently. */
export async function deleteAccount(userId: string, id: string): Promise<void> {
  const acc = await getAccount(userId, id);
  if (!acc) throw new ApiError(404, "Account not found.");
  const count = (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?", [userId]))!.n;
  if (count <= 1) fail({ account: "You need at least one account." });
  const use = await accountUsage(userId, id);
  if (use.transactions || use.transfers) {
    const parts = [
      use.transactions ? `${use.transactions} ${use.transactions === 1 ? "transaction" : "transactions"}` : "",
      use.transfers ? `${use.transfers} ${use.transfers === 1 ? "transfer" : "transfers"}` : "",
    ].filter(Boolean);
    fail({ account: `${acc.name} is used by ${parts.join(" and ")}. Move or delete them first, then delete the account.` });
  }
  await db.run("DELETE FROM accounts WHERE id = ? AND user_id = ?", [id, userId]);
}

/* ---------- transfers ---------- */

type TRow = { id: string; from_account: string; to_account: string; amount: number; date: string; note: string };
const toTransfer = (r: TRow): Transfer => ({ id: r.id, from: r.from_account, to: r.to_account, amount: r.amount, date: r.date, note: r.note });

export async function listTransfers(userId: string): Promise<Transfer[]> {
  return (await db.all<TRow>("SELECT id, from_account, to_account, amount, date, note FROM transfers WHERE user_id = ? ORDER BY date DESC, created_at DESC, id", [userId])).map(toTransfer);
}

export type TransferInput = { from: string; to: string; amount: number; date: string; note: string };

export async function parseTransferInput(userId: string, body: Record<string, unknown>): Promise<TransferInput> {
  const errors: Record<string, string> = {};
  const from = typeof body.from === "string" ? body.from : "";
  const to = typeof body.to === "string" ? body.to : "";
  if (!from || !(await accountExists(userId, from))) errors.from = "Choose the account the money comes from.";
  if (!to || !(await accountExists(userId, to))) errors.to = "Choose the account the money goes to.";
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

export async function createTransfer(userId: string, input: TransferInput): Promise<Transfer> {
  const id = newId();
  await db.run("INSERT INTO transfers (id, user_id, from_account, to_account, amount, date, note, created_at) VALUES (?,?,?,?,?,?,?,?)", [
    id, userId, input.from, input.to, input.amount, input.date, input.note, Date.now(),
  ]);
  return { id, ...input };
}

export async function deleteTransfer(userId: string, id: string): Promise<void> {
  const res = await db.run("DELETE FROM transfers WHERE id = ? AND user_id = ?", [id, userId]);
  if (!res.changes) throw new ApiError(404, "Transfer not found.");
}
