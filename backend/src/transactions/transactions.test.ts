import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../app.js";
import { hashSessionToken, type AuthRepository, type SafeUser } from "../auth/repository.js";
import {
  InvalidAccountReferenceError,
  InvalidCategoryReferenceError,
  type CreateTransactionInput,
  type Transaction,
  type TransactionFilters,
  type TransactionPage,
  type TransactionRepository,
  type TransactionType,
  type UpdateTransactionInput,
} from "./repository.js";

const FRONTEND_ORIGIN = "http://localhost:3000";

type StoredTransaction = {
  ownerId: string;
  transaction: Transaction;
  deleted: boolean;
};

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

class MemoryTransactionRepository implements TransactionRepository {
  readonly records = new Map<string, StoredTransaction>();
  readonly accounts = new Map<string, { ownerId: string; active: boolean }>();
  readonly categories = new Map<string, TransactionType | null>([
    ["food", "expense"],
    ["housing", "expense"],
    ["income", "income"],
    ["inactive", null],
  ]);
  private timestamp = 0;

  addAccount(id: string, ownerId: string, active = true) {
    this.accounts.set(id, { ownerId, active });
  }

  async list(userId: string, filters: TransactionFilters): Promise<TransactionPage> {
    const filtered = [...this.records.values()]
      .filter(({ ownerId, deleted, transaction }) => {
        if (ownerId !== userId || deleted) return false;
        if (filters.type && transaction.type !== filters.type) return false;
        if (filters.accountId && transaction.accountId !== filters.accountId) return false;
        if (filters.categoryId && transaction.categoryId !== filters.categoryId) return false;
        if (filters.from && transaction.transactionDate < filters.from) return false;
        if (filters.to && transaction.transactionDate > filters.to) return false;
        return true;
      })
      .map(({ transaction }) => transaction)
      .sort(
        (a, b) =>
          b.transactionDate.localeCompare(a.transactionDate) ||
          b.createdAt.localeCompare(a.createdAt) ||
          b.id.localeCompare(a.id),
      );
    const offset = (filters.page - 1) * filters.limit;
    return {
      transactions: filtered.slice(offset, offset + filters.limit),
      page: filters.page,
      limit: filters.limit,
      total: filtered.length,
      totalPages: Math.ceil(filtered.length / filters.limit),
    };
  }

  async findById(userId: string, transactionId: string): Promise<Transaction | null> {
    const record = this.records.get(transactionId);
    return record?.ownerId === userId && !record.deleted ? record.transaction : null;
  }

  async create(userId: string, input: CreateTransactionInput): Promise<Transaction> {
    this.assertAccount(userId, input.accountId);
    this.assertCategory(input.categoryId, input.type);
    const now = this.nextTimestamp();
    const transaction: Transaction = {
      id: input.id,
      accountId: input.accountId,
      categoryId: input.categoryId,
      type: input.type,
      title: input.title,
      note: input.note,
      amountMinor: input.amountMinor,
      currency: "VND",
      transactionDate: input.transactionDate,
      status: "confirmed",
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(transaction.id, { ownerId: userId, transaction, deleted: false });
    return transaction;
  }

  async update(
    userId: string,
    transactionId: string,
    input: UpdateTransactionInput,
  ): Promise<Transaction | null> {
    const record = this.records.get(transactionId);
    if (record?.ownerId !== userId || record.deleted) return null;
    if (input.accountId !== undefined) this.assertAccount(userId, input.accountId);
    if (input.categoryId !== undefined || input.type !== undefined) {
      this.assertCategory(
        input.categoryId ?? record.transaction.categoryId,
        input.type ?? record.transaction.type,
      );
    }
    record.transaction = {
      ...record.transaction,
      ...input,
      updatedAt: this.nextTimestamp(),
    };
    return record.transaction;
  }

  async delete(userId: string, transactionId: string): Promise<boolean> {
    const record = this.records.get(transactionId);
    if (record?.ownerId !== userId) return false;
    record.deleted = true;
    return true;
  }

  private assertAccount(userId: string, accountId: string) {
    const account = this.accounts.get(accountId);
    if (!account || !account.active || account.ownerId !== userId) {
      throw new InvalidAccountReferenceError();
    }
  }

  private assertCategory(categoryId: string, type: TransactionType) {
    if (this.categories.get(categoryId) !== type) {
      throw new InvalidCategoryReferenceError();
    }
  }

  private nextTimestamp() {
    this.timestamp += 1;
    return new Date(Date.UTC(2025, 0, 1, 0, 0, this.timestamp)).toISOString();
  }
}

function setup() {
  const authRepository = new MemoryAuthRepository();
  const transactionRepository = new MemoryTransactionRepository();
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
  const accountA = randomUUID();
  const accountB = randomUUID();
  const archivedAccount = randomUUID();
  const tokenA = randomBytes(32).toString("base64url");
  const tokenB = randomBytes(32).toString("base64url");
  authRepository.usersByTokenHash.set(hashSessionToken(tokenA), userA);
  authRepository.usersByTokenHash.set(hashSessionToken(tokenB), userB);
  transactionRepository.addAccount(accountA, userA.id);
  transactionRepository.addAccount(accountB, userB.id);
  transactionRepository.addAccount(archivedAccount, userA.id, false);
  const app = buildApp({
    frontendOrigin: FRONTEND_ORIGIN,
    checkDatabase: async () => undefined,
    authRepository,
    transactionRepository,
    loggerEnabled: false,
  });
  return {
    app,
    transactionRepository,
    userA,
    userB,
    accountA,
    accountB,
    archivedAccount,
    tokenA,
    tokenB,
  };
}

function headers(token: string, origin = FRONTEND_ORIGIN) {
  return {
    cookie: `spendwise_session=${token}`,
    origin,
    "content-type": "application/json",
  };
}

function transactionPayload(accountId: string, overrides: Record<string, unknown> = {}) {
  return {
    accountId,
    categoryId: "food",
    type: "expense",
    title: "Lunch",
    amountMinor: 12500,
    transactionDate: "2025-03-10",
    ...overrides,
  };
}

async function createTransaction(
  app: ReturnType<typeof buildApp>,
  token: string,
  accountId: string,
  payload: Record<string, unknown> = transactionPayload(accountId),
) {
  return app.inject({
    method: "POST",
    url: "/api/v1/transactions",
    headers: headers(token),
    payload,
  });
}

test("all transaction endpoints require an authenticated session", async () => {
  const { app } = setup();
  try {
    const id = randomUUID();
    const requests = [
      { method: "GET" as const, url: "/api/v1/transactions" },
      { method: "GET" as const, url: `/api/v1/transactions/${id}` },
      {
        method: "POST" as const,
        url: "/api/v1/transactions",
        payload: transactionPayload(randomUUID()),
      },
      {
        method: "PATCH" as const,
        url: `/api/v1/transactions/${id}`,
        payload: { title: "New title" },
      },
      { method: "DELETE" as const, url: `/api/v1/transactions/${id}` },
    ];
    for (const request of requests) {
      const requestHeaders: Record<string, string> = { origin: FRONTEND_ORIGIN };
      if (request.payload) requestHeaders["content-type"] = "application/json";
      const response = await app.inject({ ...request, headers: requestHeaders });
      assert.equal(response.statusCode, 401);
    }
  } finally {
    await app.close();
  }
});

test("list scopes results to the session user and applies pagination and filters", async () => {
  const { app, accountA, accountB, tokenA, tokenB } = setup();
  try {
    const first = await createTransaction(
      app,
      tokenA,
      accountA,
      transactionPayload(accountA, { transactionDate: "2025-03-01" }),
    );
    const second = await createTransaction(
      app,
      tokenA,
      accountA,
      transactionPayload(accountA, { transactionDate: "2025-03-15", amountMinor: 15000 }),
    );
    const income = await createTransaction(
      app,
      tokenA,
      accountA,
      transactionPayload(accountA, {
        categoryId: "income",
        type: "income",
        title: "Salary",
        transactionDate: "2025-03-20",
      }),
    );
    const otherUser = await createTransaction(
      app,
      tokenB,
      accountB,
      transactionPayload(accountB),
    );
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 201);
    assert.equal(income.statusCode, 201);
    assert.equal(otherUser.statusCode, 201);

    const page = await app.inject({
      method: "GET",
      url: `/api/v1/transactions?page=2&limit=1&type=expense&accountId=${accountA}&categoryId=food&from=2025-03-01&to=2025-03-31`,
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(page.statusCode, 200);
    assert.equal(page.json().data.transactions.length, 1);
    assert.equal(page.json().data.transactions[0].transactionDate, "2025-03-01");
    assert.deepEqual(page.json().data.pagination, {
      page: 2,
      limit: 1,
      total: 2,
      totalPages: 2,
    });

    const listB = await app.inject({
      method: "GET",
      url: `/api/v1/transactions?accountId=${accountB}`,
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.deepEqual(listB.json().data.transactions, []);
    const unfiltered = await app.inject({
      method: "GET",
      url: "/api/v1/transactions",
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(unfiltered.json().data.transactions.length, 3);
    assert.equal(unfiltered.json().data.transactions[0].type, "income");
  } finally {
    await app.close();
  }
});

test("query validation rejects invalid UUIDs, ranges, and unknown parameters", async () => {
  const { app, tokenA } = setup();
  try {
    for (const url of [
      "/api/v1/transactions/not-a-uuid",
      "/api/v1/transactions?page=0",
      "/api/v1/transactions?limit=101",
      "/api/v1/transactions?accountId=not-a-uuid",
      "/api/v1/transactions?from=2025-02-31",
      "/api/v1/transactions?from=2025-03-20&to=2025-03-01",
      "/api/v1/transactions?unexpected=true",
    ]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { cookie: `spendwise_session=${tokenA}` },
      });
      assert.equal(response.statusCode, 400, url);
    }
    const missing = await app.inject({
      method: "GET",
      url: `/api/v1/transactions/${randomUUID()}`,
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, "TRANSACTION_NOT_FOUND");
  } finally {
    await app.close();
  }
});

test("create validates fields, account ownership, category compatibility, and VND amounts", async () => {
  const { app, userB, accountA, accountB, archivedAccount, tokenA } = setup();
  try {
    const invalidPayloads = [
      transactionPayload(accountA, { amountMinor: 0 }),
      transactionPayload(accountA, { amountMinor: -1 }),
      transactionPayload(accountA, { amountMinor: 1.5 }),
      transactionPayload(accountA, { amountMinor: Number.MAX_SAFE_INTEGER + 1 }),
      transactionPayload(accountA, { transactionDate: "2025-02-31" }),
      transactionPayload(accountA, { type: "expense", categoryId: "income" }),
      transactionPayload(accountA, { type: "income", categoryId: "food" }),
      transactionPayload(accountA, { categoryId: "missing" }),
      transactionPayload(accountA, { categoryId: "inactive" }),
      transactionPayload(accountB),
      transactionPayload(archivedAccount),
      transactionPayload(accountA, { userId: userB.id }),
      transactionPayload(accountA, { currency: "USD" }),
    ];
    for (const payload of invalidPayloads) {
      const response = await createTransaction(app, tokenA, accountA, payload);
      assert.equal(response.statusCode, 400);
    }

    const valid = await createTransaction(app, tokenA, accountA);
    assert.equal(valid.statusCode, 201);
    assert.equal(valid.json().data.transaction.amountMinor, 12500);
    assert.equal(valid.json().data.transaction.currency, "VND");
    assert.equal(valid.json().data.transaction.note, "");
    assert.equal("userId" in valid.json().data.transaction, false);
  } finally {
    await app.close();
  }
});

test("get hides missing and other users' transactions and validates UUIDs", async () => {
  const { app, accountA, tokenA, tokenB } = setup();
  try {
    const created = await createTransaction(app, tokenA, accountA);
    const id = created.json().data.transaction.id as string;
    const own = await app.inject({
      method: "GET",
      url: `/api/v1/transactions/${id}`,
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(own.statusCode, 200);
    assert.equal(own.json().data.transaction.id, id);

    const foreign = await app.inject({
      method: "GET",
      url: `/api/v1/transactions/${id}`,
      headers: { cookie: `spendwise_session=${tokenB}` },
    });
    assert.equal(foreign.statusCode, 404);
    const invalid = await app.inject({
      method: "GET",
      url: "/api/v1/transactions/not-a-uuid",
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(invalid.statusCode, 400);
  } finally {
    await app.close();
  }
});

test("patch updates allowed fields and rejects invalid, foreign, or unknown fields", async () => {
  const { app, accountA, accountB, archivedAccount, tokenA, tokenB } = setup();
  try {
    const created = await createTransaction(app, tokenA, accountA);
    const id = created.json().data.transaction.id as string;
    const updated = await app.inject({
      method: "PATCH",
      url: `/api/v1/transactions/${id}`,
      headers: headers(tokenA),
      payload: {
        title: "  Updated lunch  ",
        note: "with a colleague",
        amountMinor: 20000,
        transactionDate: "2025-03-11",
      },
    });
    assert.equal(updated.statusCode, 200);
    assert.equal(updated.json().data.transaction.title, "Updated lunch");
    assert.equal(updated.json().data.transaction.note, "with a colleague");
    assert.equal(updated.json().data.transaction.amountMinor, 20000);

    const invalidPayloads = [
      { amountMinor: 0 },
      { amountMinor: Number.MAX_SAFE_INTEGER + 1 },
      { transactionDate: "2025-02-29" },
      { type: "income" },
      { categoryId: "missing" },
      { accountId: accountB },
      { accountId: archivedAccount },
      { unknown: "field" },
      { userId: randomUUID() },
      {},
    ];
    for (const payload of invalidPayloads) {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/transactions/${id}`,
        headers: headers(tokenA),
        payload,
      });
      assert.equal(response.statusCode, 400);
    }

    const foreign = await app.inject({
      method: "PATCH",
      url: `/api/v1/transactions/${id}`,
      headers: headers(tokenB),
      payload: { title: "Unauthorized" },
    });
    assert.equal(foreign.statusCode, 404);
    const missing = await app.inject({
      method: "PATCH",
      url: `/api/v1/transactions/${randomUUID()}`,
      headers: headers(tokenA),
      payload: { title: "Missing" },
    });
    assert.equal(missing.statusCode, 404);
  } finally {
    await app.close();
  }
});

test("delete soft-deletes an owned transaction and is repeatable", async () => {
  const { app, transactionRepository, accountA, tokenA, tokenB } = setup();
  try {
    const created = await createTransaction(app, tokenA, accountA);
    const id = created.json().data.transaction.id as string;
    assert.equal(transactionRepository.records.get(id)?.deleted, false);

    const foreign = await app.inject({
      method: "DELETE",
      url: `/api/v1/transactions/${id}`,
      headers: { cookie: `spendwise_session=${tokenB}`, origin: FRONTEND_ORIGIN },
    });
    assert.equal(foreign.statusCode, 404);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const deleted = await app.inject({
        method: "DELETE",
        url: `/api/v1/transactions/${id}`,
        headers: { cookie: `spendwise_session=${tokenA}`, origin: FRONTEND_ORIGIN },
      });
      assert.equal(deleted.statusCode, 204);
    }
    assert.equal(transactionRepository.records.get(id)?.deleted, true);
    const get = await app.inject({
      method: "GET",
      url: `/api/v1/transactions/${id}`,
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(get.statusCode, 404);
    const list = await app.inject({
      method: "GET",
      url: "/api/v1/transactions",
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(list.json().data.pagination.total, 0);
  } finally {
    await app.close();
  }
});

test("all transaction mutations require the configured Origin", async () => {
  const { app, accountA, tokenA } = setup();
  try {
    const created = await createTransaction(app, tokenA, accountA);
    const id = created.json().data.transaction.id as string;
    const mutations = [
      {
        method: "POST" as const,
        url: "/api/v1/transactions",
        payload: transactionPayload(accountA),
      },
      {
        method: "PATCH" as const,
        url: `/api/v1/transactions/${id}`,
        payload: { title: "Changed title" },
      },
      { method: "DELETE" as const, url: `/api/v1/transactions/${id}` },
    ];
    for (const mutation of mutations) {
      for (const origin of [undefined, "http://localhost:3001", "https://untrusted.example"]) {
        const requestHeaders: Record<string, string> = {
          cookie: `spendwise_session=${tokenA}`,
        };
        if (mutation.payload) requestHeaders["content-type"] = "application/json";
        if (origin !== undefined) requestHeaders.origin = origin;
        const response = await app.inject({ ...mutation, headers: requestHeaders });
        assert.equal(response.statusCode, 403);
        assert.equal(response.json().error.code, "CSRF_FORBIDDEN");
      }
    }
  } finally {
    await app.close();
  }
});
