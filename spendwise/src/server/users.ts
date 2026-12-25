import { db, transaction } from "./db";
import { newId } from "./security";
import { createDefaultAccounts } from "./accounts";
import { createDefaultCategories } from "./categories";

export type UserRow = { id: string; name: string; email: string; passwordHash: string };

const COLUMNS = "id, name, email, password_hash AS passwordHash";

export function findUserByEmail(email: string): Promise<UserRow | undefined> {
  return db.get<UserRow>(`SELECT ${COLUMNS} FROM users WHERE lower(email) = lower(?)`, [email]);
}

export async function createUser(input: { name: string; email: string; passwordHash: string }): Promise<UserRow> {
  const id = newId();
  await transaction(async (t) => {
    await t.run("INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)", [id, input.name, input.email, input.passwordHash, Date.now()]);
    await createDefaultAccounts(id, t);
    await createDefaultCategories(id, t);
  });
  return { id, name: input.name, email: input.email, passwordHash: input.passwordHash };
}

export async function updatePasswordHash(userId: string, passwordHash: string) {
  await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [passwordHash, userId]);
}

/* ---------- profile, preferences, deleting the account ---------- */

export const CURRENCIES = ["VND"] as const;
export const LANGUAGES = ["en"] as const;

export type Profile = { name: string; email: string; currency: string; language: string };

export async function getProfile(userId: string): Promise<Profile> {
  return (await db.get<Profile>("SELECT name, email, currency, language FROM users WHERE id = ?", [userId])) as Profile;
}

export async function getPasswordHash(userId: string): Promise<string | null> {
  const r = await db.get<{ h: string }>("SELECT password_hash AS h FROM users WHERE id = ?", [userId]);
  return r?.h ?? null;
}

export async function saveProfile(userId: string, name: string, email: string) {
  await db.run("UPDATE users SET name = ?, email = ? WHERE id = ?", [name, email, userId]);
}

export async function savePreferences(userId: string, currency: string, language: string) {
  await db.run("UPDATE users SET currency = ?, language = ? WHERE id = ?", [currency, language, userId]);
}

/** Deletes the user. Sessions, transactions, accounts, categories, budgets, goals and transfers go with it (ON DELETE CASCADE). */
export async function deleteUser(userId: string) {
  await db.run("DELETE FROM users WHERE id = ?", [userId]);
}
