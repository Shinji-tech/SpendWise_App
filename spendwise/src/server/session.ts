import { cookies } from "next/headers";
import { SESSION_COOKIE, SESSION_DAYS } from "./config";
import { getDb } from "./db";
import { newId, randomToken, sha256 } from "./security";

export type SessionUser = { id: string; name: string; email: string };

const DAY_MS = 24 * 60 * 60 * 1000;

/** Creates a session row and returns the raw token to put in the cookie. */
export function createSession(userId: string): { token: string; expiresAt: number } {
  const db = getDb();
  const token = randomToken();
  const now = Date.now();
  const expiresAt = now + SESSION_DAYS * DAY_MS;
  db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
    sha256(token),
    userId,
    now,
    expiresAt,
  );
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now); // tidy up old sessions
  return { token, expiresAt };
}

export function setSessionCookie(token: string, expiresAt: number, secure: boolean) {
  cookies().set(SESSION_COOKIE, token, {
    httpOnly: true, // JavaScript can't read it, so XSS can't steal it
    sameSite: "lax", // not sent on cross-site POSTs
    secure,
    path: "/",
    expires: new Date(expiresAt),
  });
}

export function clearSessionCookie() {
  cookies().set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
}

/** The logged-in user for this request, or null. Safe to call from server components and handlers. */
export async function getCurrentUser(): Promise<SessionUser | null> {
  const token = cookies().get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const row = getDb()
    .prepare(
      `SELECT u.id, u.name, u.email, s.expires_at AS expiresAt
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`,
    )
    .get(sha256(token)) as (SessionUser & { expiresAt: number }) | undefined;
  if (!row || row.expiresAt < Date.now()) return null;
  return { id: row.id, name: row.name, email: row.email };
}

export function destroyCurrentSession() {
  const token = cookies().get(SESSION_COOKIE)?.value;
  if (token) getDb().prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  clearSessionCookie();
}

export function destroyAllSessions(userId: string) {
  getDb().prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

export { newId };
