import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../app.js";
import { hashSessionToken, type AuthRepository, type SafeUser } from "../auth/repository.js";
import { getCurrentMonthRange } from "./routes.js";
import type { DashboardRepository, DashboardSummary } from "./repository.js";

const FRONTEND_ORIGIN = "http://localhost:3000";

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

class MemoryDashboardRepository implements DashboardRepository {
  lastRequest: { userId: string; from: string; to: string } | null = null;
  summary: DashboardSummary = {
    currency: "VND",
    overview: { incomeMinor: "1500", expenseMinor: "500", netMinor: "1000" },
    accountBalanceMinor: "51000",
    trends: [{ date: "2025-03-20", incomeMinor: "1500", expenseMinor: "500" }],
    expenseCategories: [{ categoryId: "food", name: "Food & drinks", amountMinor: "500" }],
    recentTransactions: [],
  };

  async getSummary(userId: string, from: string, to: string): Promise<DashboardSummary> {
    this.lastRequest = { userId, from, to };
    return this.summary;
  }
}

function setup() {
  const authRepository = new MemoryAuthRepository();
  const repository = new MemoryDashboardRepository();
  const userA: SafeUser = {
    id: randomUUID(),
    name: "User A",
    email: "a@example.com",
    defaultCurrency: "VND",
    timezone: "Asia/Ho_Chi_Minh",
    createdAt: new Date().toISOString(),
  };
  const tokenA = randomBytes(32).toString("base64url");
  authRepository.usersByTokenHash.set(hashSessionToken(tokenA), userA);
  const app = buildApp({
    frontendOrigin: FRONTEND_ORIGIN,
    checkDatabase: async () => undefined,
    authRepository,
    dashboardRepository: repository,
    loggerEnabled: false,
  });
  return { app, repository, userA, tokenA };
}

test("dashboard summary requires an authenticated session", async () => {
  const { app } = setup();
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/dashboard/summary",
    });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json().error.code, "UNAUTHENTICATED");
  } finally {
    await app.close();
  }
});

test("summary uses the session identity and passes an explicit date range", async () => {
  const { app, repository, userA, tokenA } = setup();
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/dashboard/summary?from=2025-03-01&to=2025-03-31",
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(repository.lastRequest, {
      userId: userA.id,
      from: "2025-03-01",
      to: "2025-03-31",
    });
    assert.deepEqual(response.json().data.overview, {
      incomeMinor: "1500",
      expenseMinor: "500",
      netMinor: "1000",
    });
    assert.equal(response.json().data.range.timezone, "Asia/Ho_Chi_Minh");
  } finally {
    await app.close();
  }
});

test("default month uses the user's timezone and date validation rejects invalid ranges", async () => {
  assert.deepEqual(
    getCurrentMonthRange("Asia/Ho_Chi_Minh", new Date("2025-01-31T17:30:00.000Z")),
    { from: "2025-02-01", to: "2025-02-28" },
  );

  const { app, repository, userA, tokenA } = setup();
  try {
    const defaultRange = await app.inject({
      method: "GET",
      url: "/api/v1/dashboard/summary",
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(defaultRange.statusCode, 200);
    assert.deepEqual(repository.lastRequest, {
      userId: userA.id,
      from: defaultRange.json().data.range.from,
      to: defaultRange.json().data.range.to,
    });
    assert.match(defaultRange.json().data.range.from, /^\d{4}-\d{2}-01$/);

    for (const url of [
      "/api/v1/dashboard/summary?from=2025-02-31",
      "/api/v1/dashboard/summary?from=2025-03-20&to=2025-03-01",
      "/api/v1/dashboard/summary?userId=somebody",
      "/api/v1/dashboard/summary?from=2025-01-01%27%20OR%201%3D1--",
    ]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { cookie: `spendwise_session=${tokenA}` },
      });
      assert.equal(response.statusCode, 400, url);
    }
  } finally {
    await app.close();
  }
});

test("empty summary preserves zero totals and empty result arrays", async () => {
  const { app, repository, tokenA } = setup();
  repository.summary = {
    currency: "VND",
    overview: { incomeMinor: "0", expenseMinor: "0", netMinor: "0" },
    accountBalanceMinor: "0",
    trends: [],
    expenseCategories: [],
    recentTransactions: [],
  };
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/dashboard/summary?from=2025-04-01&to=2025-04-30",
      headers: { cookie: `spendwise_session=${tokenA}` },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().data.overview, {
      incomeMinor: "0",
      expenseMinor: "0",
      netMinor: "0",
    });
    assert.equal(response.json().data.accountBalanceMinor, "0");
    assert.equal(response.json().data.currency, "VND");
    assert.deepEqual(response.json().data.trends, []);
    assert.deepEqual(response.json().data.expenseCategories, []);
    assert.deepEqual(response.json().data.recentTransactions, []);
  } finally {
    await app.close();
  }
});
