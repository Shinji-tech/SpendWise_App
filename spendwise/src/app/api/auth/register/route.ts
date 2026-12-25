import { NextResponse } from "next/server";
import { ApiError, clientIp, handle, isSecureRequest, readJson } from "@/server/http";
import { blockedFor, record } from "@/server/rateLimit";
import { hashPassword } from "@/server/security";
import { createSession, setSessionCookie } from "@/server/session";
import { createUser, findUserByEmail } from "@/server/users";
import { fail, parseRegister } from "@/server/validation";

export const dynamic = "force-dynamic";

const HOUR = 60 * 60 * 1000;

export const POST = handle(async (req) => {
  const ip = clientIp(req);
  const key = `register:${ip}`;
  const wait = await blockedFor(key, 10);
  if (wait) {
    throw new ApiError(429, "Too many sign-ups from this network. Try again later.", undefined, {
      "Retry-After": String(wait),
    });
  }

  const { name, email, password } = parseRegister(await readJson(req));
  await record(key, HOUR);

  if (await findUserByEmail(email)) fail({ email: "An account with this email already exists." });

  let user;
  try {
    user = await createUser({ name, email, passwordHash: await hashPassword(password) });
  } catch (err) {
    // two sign-ups racing on the same email hit the UNIQUE constraint
    if (err instanceof Error && /UNIQUE|duplicate key/i.test(err.message)) fail({ email: "An account with this email already exists." });
    throw err;
  }

  const { token, expiresAt } = await createSession(user.id);
  setSessionCookie(token, expiresAt, isSecureRequest(req));
  return NextResponse.json({ user: { id: user.id, name: user.name, email: user.email } }, { status: 201 });
});
