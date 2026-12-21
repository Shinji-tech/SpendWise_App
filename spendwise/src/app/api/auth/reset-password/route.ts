import { NextResponse } from "next/server";
import { getDb } from "@/server/db";
import { ApiError, clientIp, handle, readJson } from "@/server/http";
import { blockedFor, record } from "@/server/rateLimit";
import { hashPassword, sha256 } from "@/server/security";
import { destroyAllSessions } from "@/server/session";
import { updatePasswordHash } from "@/server/users";
import { parseReset } from "@/server/validation";

export const dynamic = "force-dynamic";

const HOUR = 60 * 60 * 1000;

export const POST = handle(async (req) => {
  const key = `reset:${clientIp(req)}`;
  const wait = blockedFor(key, 10);
  if (wait) throw new ApiError(429, "Too many attempts. Try again later.", undefined, { "Retry-After": String(wait) });

  const { token, password } = parseReset(await readJson(req));
  record(key, HOUR);

  const db = getDb();
  const row = db
    .prepare("SELECT user_id AS userId, expires_at AS expiresAt, used_at AS usedAt FROM password_resets WHERE token_hash = ?")
    .get(sha256(token)) as { userId: string; expiresAt: number; usedAt: number | null } | undefined;

  if (!row || row.usedAt || row.expiresAt < Date.now()) {
    throw new ApiError(400, "This reset link is invalid or has expired. Request a new one.");
  }

  // Single use: claim the token first, so two simultaneous requests can't both succeed.
  const claimed = db
    .prepare("UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
    .run(Date.now(), sha256(token));
  if (!claimed.changes) throw new ApiError(400, "This reset link is invalid or has expired. Request a new one.");

  updatePasswordHash(row.userId, await hashPassword(password));
  destroyAllSessions(row.userId); // anyone logged in with the old password is signed out
  return NextResponse.json({ ok: true });
});
