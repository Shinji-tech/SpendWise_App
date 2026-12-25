import { NextResponse } from "next/server";
import { ApiError, clientIp, handle, isSecureRequest, readJson } from "@/server/http";
import { blockedFor, clear, record } from "@/server/rateLimit";
import { verifyPassword } from "@/server/security";
import { createSession, setSessionCookie } from "@/server/session";
import { findUserByEmail } from "@/server/users";
import { parseLogin } from "@/server/validation";

export const dynamic = "force-dynamic";

const WINDOW = 15 * 60 * 1000;

export const POST = handle(async (req) => {
  const { email, password } = parseLogin(await readJson(req));
  const ip = clientIp(req);
  const perPair = `login:${email}:${ip}`; // 5 tries per email from one network
  const perEmail = `login-email:${email}`; // 20 tries per email overall (stops distributed guessing)

  const wait = Math.max(await blockedFor(perPair, 5), await blockedFor(perEmail, 20));
  if (wait) {
    throw new ApiError(429, `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`, undefined, {
      "Retry-After": String(wait),
    });
  }

  const user = await findUserByEmail(email);
  // Always runs a bcrypt compare, even for unknown emails, so timing doesn't reveal which emails exist.
  const ok = await verifyPassword(password, user?.passwordHash ?? null);
  if (!user || !ok) {
    await record(perPair, WINDOW);
    await record(perEmail, WINDOW);
    // Same message for "no such email" and "wrong password".
    throw new ApiError(401, "Incorrect email or password.");
  }

  await clear(perPair);
  const { token, expiresAt } = await createSession(user.id);
  setSessionCookie(token, expiresAt, isSecureRequest(req));
  return NextResponse.json({ user: { id: user.id, name: user.name, email: user.email } });
});
