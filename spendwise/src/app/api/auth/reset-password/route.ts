import { NextResponse } from "next/server";
import { db } from "@/server/db";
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
  const wait = await blockedFor(key, 10);
  if (wait) throw new ApiError(429, "Too many attempts. Try again later.", undefined, { "Retry-After": String(wait) });

  const { token, password } = parseReset(await readJson(req));
  await record(key, HOUR);

  const row = await db.get<{ userId: string; expiresAt: number; usedAt: number | null }>(
    "SELECT user_id AS userId, expires_at AS expiresAt, used_at AS usedAt FROM password_resets WHERE token_hash = ?",
    [sha256(token)],
  );

  if (!row || row.usedAt || row.expiresAt < Date.now()) {
    throw new ApiError(400, "This reset link is invalid or has expired. Request a new one.");
  }

  // Single use: claim the token first, so two simultaneous requests can't both succeed.
  const claimed = await db.run("UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL", [Date.now(), sha256(token)]);
  if (!claimed.changes) throw new ApiError(400, "This reset link is invalid or has expired. Request a new one.");

  await updatePasswordHash(row.userId, await hashPassword(password));
  await destroyAllSessions(row.userId); // anyone logged in with the old password is signed out
  return NextResponse.json({ ok: true });
});
