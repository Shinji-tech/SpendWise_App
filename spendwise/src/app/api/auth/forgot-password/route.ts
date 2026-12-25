import { NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { RESET_TOKEN_MINUTES } from "@/server/config";
import { db } from "@/server/db";
import { ApiError, clientIp, handle, readJson } from "@/server/http";
import { publicBaseUrl, sendMail } from "@/server/mailer";
import { blockedFor, record } from "@/server/rateLimit";
import { randomToken, sha256 } from "@/server/security";
import { findUserByEmail } from "@/server/users";
import { parseEmailOnly } from "@/server/validation";

export const dynamic = "force-dynamic";

const HOUR = 60 * 60 * 1000;

export const POST = handle(async (req) => {
  const ip = clientIp(req);
  const key = `forgot:${ip}`;
  const wait = await blockedFor(key, 5);
  if (wait) {
    throw new ApiError(429, "Too many requests. Try again later.", undefined, { "Retry-After": String(wait) });
  }
  const { email } = parseEmailOnly(await readJson(req));
  await record(key, HOUR);

  const user = await findUserByEmail(email);
  if (user) {
    const token = randomToken();
    await db.run("DELETE FROM password_resets WHERE user_id = ?", [user.id]); // only the newest link works
    await db.run("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)", [
      sha256(token),
      user.id,
      Date.now() + RESET_TOKEN_MINUTES * 60 * 1000,
    ]);

    const link = `${publicBaseUrl(req)}/reset-password?token=${token}`;
    // Sent after the answer goes out, so how long the request takes doesn't reveal whether the email has an account.
    waitUntil(
      sendMail(
        email,
        "Reset your SpendWise password",
        `Hi ${user.name.split(" ")[0]},\n\nUse this link to choose a new password. It works once and expires in ${RESET_TOKEN_MINUTES} minutes:\n\n${link}\n\nIf you didn't ask for this, you can ignore this email: your password stays the same.\n\nSpendWise`,
      ),
    );
  }

  // Same answer whether or not the email exists, so this can't be used to find registered emails.
  return NextResponse.json({ ok: true });
});
