import { getDb } from "./db";
import { newId } from "./security";
import { createDefaultAccounts } from "./accounts";
import { createDefaultCategories } from "./categories";

export type UserRow = { id: string; name: string; email: string; passwordHash: string };

const COLUMNS = "id, name, email, password_hash AS passwordHash";

export function findUserByEmail(email: string): UserRow | undefined {
  return getDb().prepare(`SELECT ${COLUMNS} FROM users WHERE email = ?`).get(email) as UserRow | undefined;
}

export function createUser(input: { name: string; email: string; passwordHash: string }): UserRow {
  const id = newId();
  const db = getDb();
  db.transaction(() => {
    db.prepare("INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(id, input.name, input.email, input.passwordHash, Date.now());
    createDefaultAccounts(id);
    createDefaultCategories(id);
  })();
  return { id, name: input.name, email: input.email, passwordHash: input.passwordHash };
}

export function updatePasswordHash(userId: string, passwordHash: string) {
  getDb().prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, userId);
}

/* ---------- profile, preferences, deleting the account ---------- */

export const CURRENCIES = ["VND"] as const;
export const LANGUAGES = ["en"] as const;

export type Profile = { name: string; email: string; currency: string; language: string };

export function getProfile(userId: string): Profile {
  return getDb().prepare("SELECT name, email, currency, language FROM users WHERE id = ?").get(userId) as Profile;
}

export function getPasswordHash(userId: string): string | null {
  const r = getDb().prepare("SELECT password_hash AS h FROM users WHERE id = ?").get(userId) as { h: string } | undefined;
  return r?.h ?? null;
}

export function saveProfile(userId: string, name: string, email: string) {
  getDb().prepare("UPDATE users SET name = ?, email = ? WHERE id = ?").run(name, email, userId);
}

export function savePreferences(userId: string, currency: string, language: string) {
  getDb().prepare("UPDATE users SET currency = ?, language = ? WHERE id = ?").run(currency, language, userId);
}

/** Deletes the user. Sessions, transactions, accounts, categories, budgets, goals and transfers go with it (ON DELETE CASCADE). */
export function deleteUser(userId: string) {
  getDb().prepare("DELETE FROM users WHERE id = ?").run(userId);
}
