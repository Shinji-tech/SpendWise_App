import crypto from "node:crypto";
import bcrypt from "bcryptjs";

const BCRYPT_COST = 12;

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

// A real hash of a random string. Compared against when the email doesn't exist, so
// "unknown email" and "wrong password" take the same time and can't be told apart.
let dummyHash: Promise<string> | null = null;

export async function verifyPassword(password: string, hash: string | null): Promise<boolean> {
  if (!hash) {
    dummyHash ??= bcrypt.hash(crypto.randomBytes(16).toString("hex"), BCRYPT_COST);
    await bcrypt.compare(password, await dummyHash);
    return false;
  }
  return bcrypt.compare(password, hash);
}

/** 256 bits of randomness, safe to put in a cookie or a link. */
export function randomToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/** What we store in the database instead of the token itself. */
export function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function newId(): string {
  return crypto.randomUUID();
}
