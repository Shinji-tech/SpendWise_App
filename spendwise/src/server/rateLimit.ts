/**
 * Rate limiter whose counters live in the database (table rate_limits), so the limits hold even when the app runs on
 * many short-lived servers, as on Vercel. A key (for example "login:1.2.3.4") counts attempts inside a time window.
 */
import { db } from "./db";

/** Seconds until the key may try again, or 0 if it is still under the limit. */
export async function blockedFor(key: string, limit: number): Promise<number> {
  const r = await db.get<{ count: number; reset_at: number }>("SELECT count, reset_at FROM rate_limits WHERE key = ?", [key]);
  const now = Date.now();
  return r && r.reset_at > now && r.count >= limit ? Math.ceil((r.reset_at - now) / 1000) : 0;
}

/** Count one attempt. */
export async function record(key: string, windowMs: number): Promise<void> {
  const now = Date.now();
  await db.run(
    `INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
     ON CONFLICT (key) DO UPDATE SET
       count    = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
       reset_at = CASE WHEN rate_limits.reset_at <= ? THEN ? ELSE rate_limits.reset_at END`,
    [key, now + windowMs, now, now, now + windowMs],
  );
  if (Math.random() < 0.02) await db.run("DELETE FROM rate_limits WHERE reset_at <= ?", [now]); // tidy up now and then
}

export async function clear(key: string): Promise<void> {
  await db.run("DELETE FROM rate_limits WHERE key = ?", [key]);
}
