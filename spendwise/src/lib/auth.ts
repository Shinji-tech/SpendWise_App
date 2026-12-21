/**
 * Auth client for SpendWise. Talks to the real API routes under /api/auth.
 * The session itself is an httpOnly cookie set by the server; JavaScript never sees the token.
 */
import { api, ApiClientError } from "./api";

export type Session = { id: string; name: string; email: string };

export class AuthError extends Error {
  constructor(
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

async function call<T>(path: string, body: unknown): Promise<T> {
  try {
    return await api<T>(path, { body, redirectOn401: false });
  } catch (err) {
    if (err instanceof ApiClientError) throw new AuthError(err.message, err.fields);
    throw err;
  }
}

export async function registerUser(input: { name: string; email: string; password: string }): Promise<Session> {
  const { user } = await call<{ user: Session }>("/api/auth/register", input);
  return user;
}

export async function loginUser(input: { email: string; password: string }): Promise<Session> {
  const { user } = await call<{ user: Session }>("/api/auth/login", input);
  return user;
}

export async function signOut(): Promise<void> {
  await api("/api/auth/logout", { method: "POST", body: {}, redirectOn401: false });
}

/** The server answers the same way whether or not the email has an account. */
export async function requestPasswordReset(email: string): Promise<void> {
  await call("/api/auth/forgot-password", { email });
}

export async function resetPassword(input: { token: string; password: string }): Promise<void> {
  await call("/api/auth/reset-password", input);
}
