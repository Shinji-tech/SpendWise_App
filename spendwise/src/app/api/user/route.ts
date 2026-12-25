import { NextResponse } from "next/server";
import { ApiError, handle, readJson, requireUser } from "@/server/http";
import { blockedFor, clear, record } from "@/server/rateLimit";
import { verifyPassword } from "@/server/security";
import { clearSessionCookie } from "@/server/session";
import { deleteAllReceipts } from "@/server/receipts";
import { deleteUser, findUserByEmail, getPasswordHash, getProfile, saveProfile } from "@/server/users";
import { fail } from "@/server/validation";
import { validateEmail, validateName } from "@/lib/validators";

export const dynamic = "force-dynamic";

const WINDOW = 15 * 60 * 1000;

/** Wrong-password guesses on this screen are limited per user, so a stolen session can't be used to guess the password. */
async function checkPassword(userId: string, password: unknown, field: string) {
  const key = `confirm-password:${userId}`;
  const wait = await blockedFor(key, 5);
  if (wait) throw new ApiError(429, `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`, undefined, { "Retry-After": String(wait) });
  const ok = typeof password === "string" && password.length > 0 && password.length <= 200 && (await verifyPassword(password, await getPasswordHash(userId)));
  if (!ok) {
    await record(key, WINDOW);
    fail({ [field]: typeof password === "string" && password ? "That password isn't right." : "Enter your password to continue." });
  }
  await clear(key);
}

export const GET = handle(async () => {
  const user = await requireUser();
  return NextResponse.json({ profile: await getProfile(user.id) });
});

/** Name and email. Changing the email needs the current password, because the email is how you log in and reset your password. */
export const PATCH = handle(async (req) => {
  const user = await requireUser();
  const body = await readJson(req);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const errors: Record<string, string> = {};
  const nameErr = validateName(name);
  const emailErr = validateEmail(email);
  if (nameErr) errors.name = nameErr;
  else if (name.length > 80) errors.name = "Keep your name under 80 characters.";
  if (emailErr) errors.email = emailErr;
  else if (email.length > 254) errors.email = "That email address is too long.";
  if (Object.keys(errors).length) fail(errors);

  const current = await getProfile(user.id);
  if (email !== current.email) {
    const taken = await findUserByEmail(email);
    if (taken && taken.id !== user.id) fail({ email: "An account with this email already exists." });
    await checkPassword(user.id, body.currentPassword, "currentPassword");
  }
  await saveProfile(user.id, name, email);
  return NextResponse.json({ profile: await getProfile(user.id) });
});

/** Permanently deletes the account and every record, receipt file and session. Needs the password. */
export const DELETE = handle(async (req) => {
  const user = await requireUser();
  const body = await readJson(req);
  await checkPassword(user.id, body.password, "password");
  await deleteUser(user.id);
  await deleteAllReceipts(user.id);
  clearSessionCookie();
  return NextResponse.json({ ok: true });
});
