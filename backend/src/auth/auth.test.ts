import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../app.js";
import { hashPassword, verifyPassword } from "./password.js";
import type {
  AuthRepository,
  AuthUser,
  SafeUser,
} from "./repository.js";

const FRONTEND_ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";

type StoredSession = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
};

class MemoryAuthRepository implements AuthRepository {
  readonly usersByEmail = new Map<string, AuthUser>();
  readonly sessionsByHash = new Map<string, StoredSession>();

  async createUser(input: {
    id: string;
    name: string;
    email: string;
    passwordHash: string;
  }): Promise<SafeUser | null> {
    if (this.usersByEmail.has(input.email)) return null;
    const user: AuthUser = {
      id: input.id,
      name: input.name,
      email: input.email,
      passwordHash: input.passwordHash,
      defaultCurrency: "VND",
      timezone: "Asia/Ho_Chi_Minh",
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    this.usersByEmail.set(user.email, user);
    return safeUser(user);
  }

  async findUserByEmail(email: string): Promise<AuthUser | null> {
    return this.usersByEmail.get(email) ?? null;
  }

  async createSession(input: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void> {
    this.sessionsByHash.set(input.tokenHash, {
      ...input,
      revokedAt: null,
    });
  }

  async findActiveSession(tokenHash: string): Promise<{ id: string; user: SafeUser } | null> {
    const session = this.sessionsByHash.get(tokenHash);
    if (!session || session.revokedAt || session.expiresAt <= new Date()) return null;
    const user = [...this.usersByEmail.values()].find((candidate) => candidate.id === session.userId);
    if (!user?.isActive) return null;
    return { id: session.id, user: safeUser(user) };
  }

  async revokeSession(tokenHash: string): Promise<void> {
    const session = this.sessionsByHash.get(tokenHash);
    if (session && !session.revokedAt) session.revokedAt = new Date();
  }
}

function safeUser(user: AuthUser): SafeUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    defaultCurrency: user.defaultCurrency,
    timezone: user.timezone,
    createdAt: user.createdAt,
  };
}

function createApp(repository: AuthRepository, secureCookies = false) {
  return buildApp({
    frontendOrigin: FRONTEND_ORIGIN,
    checkDatabase: async () => undefined,
    authRepository: repository,
    sessionTtlSeconds: 7 * 24 * 60 * 60,
    secureCookies,
    loggerEnabled: false,
  });
}

function requestHeaders(origin = FRONTEND_ORIGIN) {
  return { origin, "content-type": "application/json" };
}

async function createTestUser(repository: MemoryAuthRepository, email: string) {
  const user = await repository.createUser({
    id: randomUUID(),
    name: "Test User",
    email,
    passwordHash: await hashPassword(PASSWORD),
  });
  assert.ok(user);
  return user;
}

async function createSession(
  repository: MemoryAuthRepository,
  userId: string,
  token = randomBytes(32).toString("base64url"),
) {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await repository.createSession({
    id: randomUUID(),
    userId,
    tokenHash,
    expiresAt: new Date(Date.now() + 60_000),
  });
  return { token, tokenHash };
}

test("registration creates a user with a hashed password and does not reveal account details", async () => {
  const repository = new MemoryAuthRepository();
  const app = createApp(repository);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      headers: requestHeaders(),
      payload: { name: "  Test User  ", email: "  USER@example.com  ", password: PASSWORD },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      data: { message: "Registration request processed." },
    });

    const stored = repository.usersByEmail.get("user@example.com");
    assert.ok(stored);
    assert.notEqual(stored.passwordHash, PASSWORD);
    assert.match(stored.passwordHash, /^\$scrypt\$/);
    assert.equal(await verifyPassword(PASSWORD, stored.passwordHash), true);
    assert.equal(await verifyPassword("not the password", stored.passwordHash), false);
  } finally {
    await app.close();
  }
});

test("registration rejects missing fields, invalid email, invalid password, and client IDs", async () => {
  const app = createApp(new MemoryAuthRepository());
  const invalidPayloads = [
    { name: "Test User", email: "user@example.com" },
    { name: "Test User", email: "not-an-email", password: PASSWORD },
    { name: "Test User", email: "user@example.com", password: "short" },
    { id: randomUUID(), name: "Test User", email: "user@example.com", password: PASSWORD },
  ];
  try {
    for (const payload of invalidPayloads) {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/register",
        headers: requestHeaders(),
        payload,
      });
      assert.equal(response.statusCode, 400);
      assert.equal(response.json().error.code, "INVALID_REQUEST");
    }
  } finally {
    await app.close();
  }
});

test("registration returns indistinguishable responses for new and existing normalized emails", async () => {
  const app = createApp(new MemoryAuthRepository());
  const payload = { name: "Test User", email: "user@example.com", password: PASSWORD };
  try {
    const first = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      headers: requestHeaders(),
      payload,
    });
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      headers: requestHeaders(),
      payload: { ...payload, email: " USER@example.com " },
    });
    assert.equal(first.statusCode, 200);
    assert.equal(duplicate.statusCode, 200);
    assert.deepEqual(duplicate.json(), first.json());
    assert.equal(duplicate.body.includes("users_email_key"), false);
    assert.equal(duplicate.body.includes("user@example.com"), false);
  } finally {
    await app.close();
  }
});

test("login generates a random session token and sets secure HttpOnly cookie attributes", async () => {
  const repository = new MemoryAuthRepository();
  await createTestUser(repository, "user@example.com");
  const app = createApp(repository, true);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: requestHeaders(),
      payload: { email: " USER@example.com ", password: PASSWORD },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().data.user.email, "user@example.com");

    const cookieHeader = response.headers["set-cookie"];
    const cookie = Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader;
    if (typeof cookie !== "string") throw new Error("Login did not set a session cookie.");
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=None/);
    assert.match(cookie, /Path=\/api\/v1(?:;|$)/);
    assert.match(cookie, /Max-Age=604799|Max-Age=604800/);

    const token = cookie.split(";", 1)[0]!.split("=", 2)[1]!;
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    const tokenHash = createHash("sha256").update(token).digest("hex");
    assert.equal(repository.sessionsByHash.has(tokenHash), true);
    assert.equal(repository.sessionsByHash.has(token), false);
    assert.equal(repository.sessionsByHash.get(tokenHash)?.expiresAt.getTime()! > Date.now(), true);
  } finally {
    await app.close();
  }
});

test("login uses the same generic error for an unknown email and a wrong password", async () => {
  const repository = new MemoryAuthRepository();
  await createTestUser(repository, "user@example.com");
  const app = createApp(repository);
  try {
    const wrongPassword = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: requestHeaders(),
      payload: { email: "user@example.com", password: "incorrect password" },
    });

    test("local-development session cookies use Lax and omit Secure", async () => {
      const repository = new MemoryAuthRepository();
      await createTestUser(repository, "user@example.com");
      const app = createApp(repository);
      try {
        const response = await app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          headers: requestHeaders(),
          payload: { email: "user@example.com", password: PASSWORD },
        });
        const cookieHeader = response.headers["set-cookie"];
        const cookie = Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader;
        if (typeof cookie !== "string") throw new Error("Login did not set a session cookie.");
        assert.equal(response.statusCode, 200);
        assert.match(cookie, /HttpOnly/);
        assert.match(cookie, /SameSite=Lax/);
        assert.doesNotMatch(cookie, /(?:^|;\s*)Secure(?:;|$)/);
      } finally {
        await app.close();
      }
    });
    const unknownEmail = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: requestHeaders(),
      payload: { email: "unknown@example.com", password: PASSWORD },
    });
    assert.equal(wrongPassword.statusCode, 401);
    assert.equal(unknownEmail.statusCode, 401);
    assert.equal(wrongPassword.json().error.code, unknownEmail.json().error.code);
    assert.equal(wrongPassword.json().error.message, unknownEmail.json().error.message);
    assert.equal(wrongPassword.body.includes("password_hash"), false);
  } finally {
    await app.close();
  }
});

test("authentication rejects missing, malformed, expired, revoked, and inactive sessions", async () => {
  const repository = new MemoryAuthRepository();
  const user = await createTestUser(repository, "user@example.com");
  const missingApp = createApp(repository);
  try {
    const missing = await missingApp.inject({ method: "GET", url: "/api/v1/auth/me" });
    const invalid = await missingApp.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: "spendwise_session=malformed" },
    });
    assert.equal(missing.statusCode, 401);
    assert.equal(invalid.statusCode, 401);
  } finally {
    await missingApp.close();
  }

  const expired = await createSession(repository, user.id);
  repository.sessionsByHash.get(expired.tokenHash)!.expiresAt = new Date(Date.now() - 1000);
  const revoked = await createSession(repository, user.id);
  await repository.revokeSession(revoked.tokenHash);
  const inactive = await createSession(repository, user.id);
  repository.usersByEmail.get(user.email)!.isActive = false;

  const app = createApp(repository);
  try {
    for (const { token } of [expired, revoked, inactive]) {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { cookie: `spendwise_session=${token}` },
      });
      assert.equal(response.statusCode, 401);
      assert.equal(response.json().error.code, "UNAUTHENTICATED");
    }
  } finally {
    await app.close();
  }
});

test("current-user identity comes only from the validated session, not a supplied user ID", async () => {
  const repository = new MemoryAuthRepository();
  const userA = await createTestUser(repository, "a@example.com");
  const userB = await createTestUser(repository, "b@example.com");
  const { token } = await createSession(repository, userA.id);
  const app = createApp(repository);
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/auth/me?userId=${userB.id}`,
      headers: { cookie: `spendwise_session=${token}` },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().data.user.id, userA.id);
    assert.notEqual(response.json().data.user.id, userB.id);
  } finally {
    await app.close();
  }
});

test("logout revokes the presented session and clears the cookie, including on retries", async () => {
  const repository = new MemoryAuthRepository();
  const user = await createTestUser(repository, "user@example.com");
  const { token, tokenHash } = await createSession(repository, user.id);
  const app = createApp(repository, true);
  try {
    const logout = () =>
      app.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
        headers: { origin: FRONTEND_ORIGIN, cookie: `spendwise_session=${token}` },
      });
    const first = await logout();
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().data.success, true);
    assert.ok(repository.sessionsByHash.get(tokenHash)?.revokedAt);
    const clearedCookieHeader = first.headers["set-cookie"];
    const clearedCookie = Array.isArray(clearedCookieHeader)
      ? clearedCookieHeader[0]
      : clearedCookieHeader;
    if (typeof clearedCookie !== "string") throw new Error("Logout did not clear the session cookie.");
    assert.match(clearedCookie, /HttpOnly/);
    assert.match(clearedCookie, /Secure/);
    assert.match(clearedCookie, /SameSite=None/);
    assert.match(clearedCookie, /Max-Age=0/);

    const repeated = await logout();
    assert.equal(repeated.statusCode, 200);
    assert.equal(repeated.json().data.success, true);
    const withoutCookie = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { origin: FRONTEND_ORIGIN },
    });
    assert.equal(withoutCookie.statusCode, 200);
  } finally {
    await app.close();
  }
});

test("all state-changing authentication routes reject missing, incorrect, and unexpected origins", async () => {
  const repository = new MemoryAuthRepository();
  const app = createApp(repository);
  const requests = [
    {
      url: "/api/v1/auth/register",
      payload: { name: "Test User", email: "user@example.com", password: PASSWORD },
    },
    {
      url: "/api/v1/auth/login",
      payload: { email: "user@example.com", password: PASSWORD },
    },
    { url: "/api/v1/auth/logout", payload: {} },
  ];
  const origins: Array<string | undefined> = [
    undefined,
    "http://localhost:3001",
    "https://untrusted.example",
  ];
  try {
    for (const origin of origins) {
      for (const request of requests) {
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (origin) headers.origin = origin;
        const response = await app.inject({
          method: "POST",
          url: request.url,
          headers,
          payload: request.payload,
        });
        assert.equal(response.statusCode, 403);
        assert.equal(response.json().error.code, "CSRF_FORBIDDEN");
      }
    }
    assert.equal(repository.usersByEmail.size, 0);
  } finally {
    await app.close();
  }
});

test("registration and login rate limits return the standard generic error", async () => {
  const app = createApp(new MemoryAuthRepository());
  try {
    let response;
    for (let attempt = 0; attempt < 11; attempt += 1) {
      response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: requestHeaders(),
        payload: {},
      });
    }
    assert.equal(response?.statusCode, 429);
    assert.equal(response?.json().error.code, "RATE_LIMITED");
    assert.equal(response?.body.includes("stack"), false);
  } finally {
    await app.close();
  }
});
