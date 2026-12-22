import { getDb } from "./db";
import { newId } from "./security";
import { createDefaultAccounts } from "./accounts";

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
  })();
  return { id, name: input.name, email: input.email, passwordHash: input.passwordHash };
}

export function updatePasswordHash(userId: string, passwordHash: string) {
  getDb().prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, userId);
}
