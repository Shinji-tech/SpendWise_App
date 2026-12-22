import { ApiError } from "./http";
import { validateEmail, validateName, validateNewPassword } from "@/lib/validators";
import type { AccountId, TransactionCategory, TransactionStatus } from "@/lib/data";

const CATEGORIES: TransactionCategory[] = ["housing", "utilities", "shopping", "food", "transport", "other", "income"];
const STATUSES: TransactionStatus[] = ["confirmed", "needs_review", "processing"];
const MAX_AMOUNT = 100_000_000_000; // 100 billion VND

export function fail(fields: Record<string, string>): never {
  throw new ApiError(400, Object.values(fields)[0] ?? "Invalid request.", fields);
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/* ---------- auth ---------- */

export function parseRegister(body: Record<string, unknown>) {
  const name = str(body.name).trim();
  const email = str(body.email).trim().toLowerCase();
  const password = str(body.password);
  const errors: Record<string, string> = {};
  const nameErr = validateName(name);
  const emailErr = validateEmail(email);
  const passErr = validateNewPassword(password);
  if (nameErr) errors.name = nameErr;
  if (name.length > 80) errors.name = "Keep your name under 80 characters.";
  if (emailErr) errors.email = emailErr;
  if (email.length > 254) errors.email = "That email address is too long.";
  if (passErr) errors.password = passErr;
  if (password.length > 200) errors.password = "Use at most 200 characters."; // bcrypt cost grows with input
  if (Object.keys(errors).length) fail(errors);
  return { name, email, password };
}

export function parseLogin(body: Record<string, unknown>) {
  const email = str(body.email).trim().toLowerCase();
  const password = str(body.password);
  const errors: Record<string, string> = {};
  if (!email) errors.email = "Please enter your email.";
  if (!password) errors.password = "Please enter your password.";
  if (Object.keys(errors).length) fail(errors);
  return { email: email.slice(0, 254), password: password.slice(0, 200) };
}

export function parseEmailOnly(body: Record<string, unknown>) {
  const email = str(body.email).trim().toLowerCase();
  const err = validateEmail(email);
  if (err) fail({ email: err });
  return { email };
}

export function parseReset(body: Record<string, unknown>) {
  const token = str(body.token);
  const password = str(body.password);
  const passErr = validateNewPassword(password);
  if (!token) throw new ApiError(400, "This reset link is invalid or has expired.");
  if (passErr) fail({ password: passErr });
  if (password.length > 200) fail({ password: "Use at most 200 characters." });
  return { token, password };
}

/* ---------- transactions ---------- */

export type TransactionFields = {
  type: "income" | "expense";
  title: string;
  note: string;
  amount: number;
  date: string;
  category: TransactionCategory;
  account: AccountId;
  status: TransactionStatus;
};

export function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * Validates a complete transaction. For PATCH the caller merges the patch into the stored row
 * first, so the rules are always checked against the final state.
 */
export function validateTransaction(input: Record<string, unknown>): TransactionFields {
  const errors: Record<string, string> = {};

  const type = input.type;
  if (type !== "income" && type !== "expense") errors.type = "Choose income or expense.";

  const title = str(input.title).trim();
  if (!title) errors.title = "Please enter a title.";
  else if (title.length > 100) errors.title = "Keep the title under 100 characters.";

  const note = str(input.note).trim();
  if (note.length > 500) errors.note = "Keep the note under 500 characters.";

  const amount = input.amount;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
    errors.amount = "Enter an amount greater than 0.";
  } else if (amount > MAX_AMOUNT) {
    errors.amount = "That amount is too large.";
  }

  const date = str(input.date);
  if (!isRealDate(date)) {
    errors.date = "Choose a valid date.";
  } else {
    const limit = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10); // +1 day for timezones
    if (date > limit) errors.date = "The date can't be in the future.";
    if (date < "2000-01-01") errors.date = "Choose a date after 2000.";
  }

  const category = input.category as TransactionCategory;
  if (!CATEGORIES.includes(category)) errors.category = "Choose a category.";
  else if (type === "income" && category !== "income") errors.category = "Income uses the Income category.";
  else if (type === "expense" && category === "income") errors.category = "Choose an expense category.";

  // Whether the account really belongs to this user is checked where the user is known (server/transactions.ts).
  const account = input.account as AccountId;
  if (typeof account !== "string" || !account || account.length > 64) errors.account = "Choose an account.";

  const status = input.status as TransactionStatus;
  if (!STATUSES.includes(status)) errors.status = "Invalid status.";

  if (Object.keys(errors).length) fail(errors);
  return { type, title, note, amount, date, category, account, status } as TransactionFields;
}
