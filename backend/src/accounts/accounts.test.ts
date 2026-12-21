import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../app.js";
import { hashSessionToken, type AuthRepository, type SafeUser } from "../auth/repository.js";
import type { Account, AccountRepository, AccountType } from "./repository.js";

const FRONTEND_ORIGIN = "http://localhost:3000";

type StoredAccount = Account & { ownerId: string };

class MemoryAuthRepository implements AuthRepository {
  readonly usersByTokenHash = new Map<string, SafeUser>();

  async createUser(): Promise<SafeUser | null> {
    return null;
  }

  async findUserByEmail(): Promise<null> {
    return null;
  }

  async createSession(): Promise<void> {}

  async findActiveSession(tokenHash: string): Promise<{ id: string; user: SafeUser } | null> {
    const user = this.usersByTokenHash.get(tokenHash);
    return user ? { id: "test-session", user } : null;
  }

  async revokeSession(tokenHash: string): Promise<void> {
    this.usersByTokenHash.delete(tokenHash);
  }
}

class MemoryAccountRepository implements AccountRepository {
  readonly records = new Map<string, StoredAccount>();

  async listActive(userId: string): Promise<Account[]> {
    return [...this.records.values()]
      .filter((record) => record.ownerId === userId && record.archivedAt === null)
      .map(toSafeAccount);
  }

  async findById(userId: string, accountId: string): Promise<Account | null> {
    const record = this.records.get(accountId);
    return record?.ownerId === userId ? toSafeAccount(record) : null;
  }

  async create(input: {
    userId: string;
    id: string;
    name: string;
    type: AccountType;
    openingBalanceMinor: number;
  }): Promise<Account> {
    const now = new Date().toISOString();
    const record: StoredAccount = {
      id: input.id,
      ownerId: input.userId,
      name: input.name,
      type: input.type,
      currency: "VND",
      openingBalanceMinor: input.openingBalanceMinor,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return toSafeAccount(record);
  }

  async update(
    userId: string,
    accountId: string,
    input: { name?: string; type?: AccountType; openingBalanceMinor?: number },
  ): Promise<Account | null> {
    const record = this.records.get(accountId);
    if (record?.ownerId !== userId || record.archivedAt !== null) return null;
    if (input.name !== undefined) record.name = input.name;
    if (input.type !== undefined) record.type = input.type;
    if (input.openingBalanceMinor !== undefined) {
      record.openingBalanceMinor = input.openingBalanceMinor;
    }
    record.updatedAt = new Date().toISOString();
    return toSafeAccount(record);
  }

  async archive(userId: string, accountId: string): Promise<Account | null> {
    const record = this.records.get(accountId);
    if (record?.ownerId !== userId) return null;
    record.archivedAt ??= new Date().toISOString();
    record.updatedAt = new Date().toISOString();
    return toSafeAccount(record);
  }
}

function toSafeAccount(record: StoredAccount): Account {
  return {
    id: record.id,
    name: record.name,
    type: record.type,
    currency: record.currency,
    openingBalanceMinor: record.openingBalanceMinor,
    archivedAt: record.archivedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function setup() {
  const authRepository = new MemoryAuthRepository();
  const accountRepository = new MemoryAccountRepository();
  const userA: SafeUser = {
    id: randomUUID(),
    name: "User A",
    email: "a@example.com",
    defaultCurrency: "VND",
    timezone: "Asia/Ho_Chi_Minh",
    createdAt: new Date().toISOString(),
  };
  const userB: SafeUser = {
    ...userA,
    id: randomUUID(),
    name: "User B",
    email: "b@example.com",
  };
  const tokenA = randomBytes(32).toString("base64url");
  const tokenB = randomBytes(32).toString("base64url");
  authRepository.usersByTokenHash.set(hashSessionToken(tokenA), userA);
  authRepository.usersByTokenHash.set(hashSessionToken(tokenB), userB);
  const app = buildApp({
    frontendOrigin: FRONTEND_ORIGIN,
    checkDatabase: async () => undefined,
    authRepository,
    accountRepository,
    loggerEnabled: false,
  });
  return { app, accountRepository, userA, userB, tokenA, tokenB };
}

function headers(token: string, origin = FRONTEND_ORIGIN) {
  return {
    cookie: `spendwise_session=${token}`,
    origin,
    "content-type": "application/json",
  };
}

async function createAccount(
  app: ReturnType<typeof buildApp>,
  token: string,
  payload: Record<string, unknown> = { name: "Cash", type: "cash" },
) {
  return app.inject({
    method: "POST",
    url: "/api/v1/accounts",
    headers: headers(token),
    payload,
  });
}

test("account routes require an authenticated session", async () => {
  const { app } = setup();
  const accountId = randomUUID();
  try {
    const requests = [
      { method: "GET" as const, url: "/api/v1/accounts" },
      { method: "GET" as const, url: `/api/v1/accounts/${accountId}` },
      {
        method: "POST" as const,
        url: "/api/v1/accounts",
        payload: { name: "Cash", type: "cash" },
      },
      {
        method: "PATCH" as const,
        url: `/api/v1/accounts/${accountId}`,
        payload: { name: "Updated" },
      },
      { method: "DELETE" as const, url: `/api/v1/accounts/${accountId}` },
    ];
    for (const request of requests) {
      const requestHeaders: Record<string, string> = { origin: FRONTEND_ORIGIN };
      if (request.payload) requestHeaders["content-type"] = "application/json";
      const response = await app.inject({
        ...request,
        headers: requestHeaders,
      });
      assert.equal(response.statusCode, 401);
    }
  } finally {
    await app.close();
  }
});

test("listing returns only active accounts owned by the authenticated user", async () => {
  const { app, accountRepository, userA, tokenA, tokenB } = setup();
  try {
    const empty = await app.inject({
      method: "GET",
      url: `/api/v1/accounts?userId=${userA.id}`,
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(empty.statusCode, 200);
    assert.deepEqual(empty.json(), { data: { accounts: [] } });

    await createAccount(app, tokenA);
    const listA = await app.inject({
      method: "GET",
      url: `/api/v1/accounts?userId=${randomUUID()}`,
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    const listB = await app.inject({
      method: "GET",
      url: "/api/v1/accounts",
      headers: { cookie: `spendwise_session=${tokenB}` },
    });
    assert.equal(listA.statusCode, 200);
    assert.equal(listA.json().data.accounts.length, 1);
    assert.equal("userId" in listA.json().data.accounts[0], false);
    assert.deepEqual(listB.json(), { data: { accounts: [] } });
    assert.equal(accountRepository.records.size, 1);
  } finally {
    await app.close();
  }
});

test("create validates fields, derives ownership from the session, and defaults VND balance", async () => {
  const { app, accountRepository, userA, userB, tokenA } = setup();
  try {
    const invalidPayloads = [
      { name: "  ", type: "cash" },
      { name: "Cash", type: "crypto" },
      { name: "Cash", type: "cash", openingBalanceMinor: -1 },
      { name: "Cash", type: "cash", openingBalanceMinor: Number.MAX_SAFE_INTEGER + 1 },
      { name: "Cash", type: "cash", userId: userB.id },
      { name: "Cash", type: "cash", currency: "USD" },
    ];
    for (const payload of invalidPayloads) {
      const response = await createAccount(app, tokenA, payload);
      assert.equal(response.statusCode, 400);
      assert.equal(response.json().error.code, "INVALID_REQUEST");
    }

    const response = await createAccount(app, tokenA, {
      name: "  Daily Cash  ",
      type: "wallet",
      openingBalanceMinor: 125_000,
    });
    assert.equal(response.statusCode, 201);
    const account = response.json().data.account;
    assert.equal(account.name, "Daily Cash");
    assert.equal(account.type, "wallet");
    assert.equal(account.currency, "VND");
    assert.equal(account.openingBalanceMinor, 125_000);
    assert.equal("userId" in account, false);
    assert.equal([...accountRepository.records.values()][0]?.ownerId, userA.id);
  } finally {
    await app.close();
  }
});

test("get validates UUIDs and returns 404 for another user's or missing accounts", async () => {
  const { app, tokenA, tokenB } = setup();
  try {
    const created = await createAccount(app, tokenA);
    const accountId = created.json().data.account.id as string;
    const owned = await app.inject({
      method: "GET",
      url: `/api/v1/accounts/${accountId}`,
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(owned.statusCode, 200);
    assert.equal(owned.json().data.account.id, accountId);

    for (const url of [
      `/api/v1/accounts/${accountId}`,
      `/api/v1/accounts/${randomUUID()}`,
    ]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { cookie: `spendwise_session=${tokenB}` },
      });
      assert.equal(response.statusCode, 404);
      assert.equal(response.json().error.code, "ACCOUNT_NOT_FOUND");
    }
    const invalidId = await app.inject({
      method: "GET",
      url: "/api/v1/accounts/not-a-uuid%27%20OR%201%3D1--",
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(invalidId.statusCode, 400);
  } finally {
    await app.close();
  }
});

test("patch updates only allowed fields and preserves concurrent disjoint changes", async () => {
  const { app, userA, userB, tokenA, tokenB } = setup();
  try {
    const created = await createAccount(app, tokenA);
    const accountId = created.json().data.account.id as string;
    for (const payload of [
      { openingBalanceMinor: -1 },
      { type: "crypto" },
      { currency: "USD" },
      { userId: userB.id },
      {},
    ]) {
      const invalid = await app.inject({
        method: "PATCH",
        url: `/api/v1/accounts/${accountId}`,
        headers: headers(tokenA),
        payload,
      });
      assert.equal(invalid.statusCode, 400);
      assert.equal(invalid.json().error.code, "INVALID_REQUEST");
    }
    assert.equal(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/v1/accounts/${accountId}`,
          headers: headers(tokenB),
          payload: { name: "Hijacked" },
        })
      ).statusCode,
      404,
    );

    const [rename, changeType] = await Promise.all([
      app.inject({
        method: "PATCH",
        url: `/api/v1/accounts/${accountId}`,
        headers: headers(tokenA),
        payload: { name: "Emergency cash" },
      }),
      app.inject({
        method: "PATCH",
        url: `/api/v1/accounts/${accountId}`,
        headers: headers(tokenA),
        payload: { type: "bank", openingBalanceMinor: 9_000 },
      }),
    ]);
    assert.equal(rename.statusCode, 200);
    assert.equal(changeType.statusCode, 200);
    const final = (
      await app.inject({
        method: "GET",
        url: `/api/v1/accounts/${accountId}`,
        headers: { cookie: `spendwise_session=${tokenA}` },
      })
    ).json().data.account;
    assert.equal(final.name, "Emergency cash");
    assert.equal(final.type, "bank");
    assert.equal(final.openingBalanceMinor, 9_000);
    assert.notEqual(userA.id, userB.id);
  } finally {
    await app.close();
  }
});

test("delete archives idempotently and hides the archived account from the active list", async () => {
  const { app, tokenA, tokenB } = setup();
  try {
    const created = await createAccount(app, tokenA);
    const accountId = created.json().data.account.id as string;

    const forbidden = await app.inject({
      method: "DELETE",
      url: `/api/v1/accounts/${accountId}`,
      headers: { cookie: `spendwise_session=${tokenB}`, origin: FRONTEND_ORIGIN },
    });
    assert.equal(forbidden.statusCode, 404);

    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/v1/accounts/${accountId}`,
      headers: { cookie: `spendwise_session=${tokenA}`, origin: FRONTEND_ORIGIN },
    });
    assert.equal(deleted.statusCode, 200);
    assert.ok(deleted.json().data.account.archivedAt);
    const repeated = await app.inject({
      method: "DELETE",
      url: `/api/v1/accounts/${accountId}`,
      headers: { cookie: `spendwise_session=${tokenA}`, origin: FRONTEND_ORIGIN },
    });
    assert.equal(repeated.statusCode, 200);
    assert.equal(
      (
        await app.inject({
          method: "GET",
          url: "/api/v1/accounts",
          headers: { cookie: `spendwise_session=${tokenA}` },
        })
      ).json().data.accounts.length,
      0,
    );
    assert.equal(
      (
        await app.inject({
          method: "GET",
          url: `/api/v1/accounts/${accountId}`,
          headers: { cookie: `spendwise_session=${tokenA}` },
        })
      ).json().data.account.archivedAt !== null,
      true,
    );
  } finally {
    await app.close();
  }
});

test("all account mutations require the configured Origin", async () => {
  const { app, tokenA } = setup();
  try {
    const created = await createAccount(app, tokenA);
    const accountId = created.json().data.account.id as string;
    const mutations = [
      { method: "POST" as const, url: "/api/v1/accounts", payload: { name: "Bank", type: "bank" } },
      { method: "PATCH" as const, url: `/api/v1/accounts/${accountId}`, payload: { name: "Bank" } },
      { method: "DELETE" as const, url: `/api/v1/accounts/${accountId}`, payload: {} },
    ];
    for (const mutation of mutations) {
      for (const origin of [undefined, "http://localhost:3001", "https://untrusted.example"]) {
        const requestHeaders: Record<string, string> = {
          cookie: `spendwise_session=${tokenA}`,
          "content-type": "application/json",
        };
        if (origin !== undefined) requestHeaders.origin = origin;
        const response = await app.inject({
          ...mutation,
          headers: requestHeaders,
        });
        assert.equal(response.statusCode, 403);
        assert.equal(response.json().error.code, "CSRF_FORBIDDEN");
      }
    }
  } finally {
    await app.close();
  }
});
