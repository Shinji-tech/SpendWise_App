import { cookies } from "next/headers";
import { SESSION_COOKIE, SESSION_DAYS } from "./config";
import { db } from "./db";
import { newId, randomToken, sha256 } from "./security";

export type SessionUser = { id: string; name: string; email: string };

const DAY_MS = 24 * 60 * 60 * 1000;

/** Creates a session row and returns the raw token to put in the cookie. */
export async function createSession(userId: string): Promise<{ token: string; expiresAt: number }> {
  const token = randomToken();
  const now = Date.now();
  const expiresAt = now + SESSION_DAYS * DAY_MS;
  await db.run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)", [sha256(token), userId, now, expiresAt]);
  await db.run("DELETE FROM sessions WHERE expires_at < ?", [now]); // tidy up old sessions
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
  const row = await db.get<SessionUser & { expiresAt: number }>(
    `SELECT u.id, u.name, u.email, s.expires_at AS expiresAt
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`,
    [sha256(token)],
  );
  if (!row || row.expiresAt < Date.now()) return null;
  return { id: row.id, name: row.name, email: row.email };
}

export async function destroyCurrentSession() {
  const token = cookies().get(SESSION_COOKIE)?.value;
  if (token) await db.run("DELETE FROM sessions WHERE token_hash = ?", [sha256(token)]);
  clearSessionCookie();
}

export async function destroyAllSessions(userId: string) {
  await db.run("DELETE FROM sessions WHERE user_id = ?", [userId]);
}

export { newId };
