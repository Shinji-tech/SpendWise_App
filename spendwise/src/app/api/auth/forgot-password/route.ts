import { NextResponse } from "next/server";
import { RESET_TOKEN_MINUTES } from "@/server/config";
import { getDb } from "@/server/db";
import { ApiError, clientIp, handle, readJson } from "@/server/http";
import { blockedFor, record } from "@/server/rateLimit";
import { randomToken, sha256 } from "@/server/security";
import { findUserByEmail } from "@/server/users";
import { parseEmailOnly } from "@/server/validation";

export const dynamic = "force-dynamic";

const HOUR = 60 * 60 * 1000;

export const POST = handle(async (req) => {
  const ip = clientIp(req);
  const key = `forgot:${ip}`;
  const wait = blockedFor(key, 5);
  if (wait) {
    throw new ApiError(429, "Too many requests. Try again later.", undefined, { "Retry-After": String(wait) });
  }
  const { email } = parseEmailOnly(await readJson(req));
  record(key, HOUR);

  const user = findUserByEmail(email);
  if (user) {
    const db = getDb();
    const token = randomToken();
    db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(user.id); // only the newest link works
    db.prepare("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      sha256(token),
      user.id,
      Date.now() + RESET_TOKEN_MINUTES * 60 * 1000,
    );

    // No email service is connected yet, so the link is printed in the server console.
    // Replace this with an email send (Resend, SendGrid, SMTP...) before going live.
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost:3000";
    const proto = req.headers.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
    console.log(`\n[SpendWise] Password reset link for ${email}:\n  ${proto}://${host}/reset-password?token=${token}\n`);
  }

  // Same answer whether or not the email exists, so this can't be used to find registered emails.
  return NextResponse.json({ ok: true });
});
