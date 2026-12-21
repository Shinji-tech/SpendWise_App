import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import test from "node:test";
import { buildApp } from "../app.js";
import { createPostgresAccountRepository } from "../accounts/repository.js";
import { createPostgresAuthRepository } from "../auth/repository.js";
import { createPostgresTransactionRepository } from "../transactions/repository.js";
import { createPostgresDashboardRepository } from "../dashboard/repository.js";
import { getCurrentMonthRange } from "../dashboard/routes.js";
import { runMigrations } from "./migrate.js";
import { seedCategories } from "./seed.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

test(
  "migrates an empty test database and safely repeats category seeding",
  { skip: testDatabaseUrl ? false : "Set TEST_DATABASE_URL to a dedicated database ending in _test." },
  async () => {
    assert.ok(testDatabaseUrl);
    const databaseUrl = new URL(testDatabaseUrl);
    const databaseName = decodeURIComponent(databaseUrl.pathname.slice(1));
    assert.match(databaseName, /_test$/i, "Refusing to run migrations outside a database ending in _test.");

    const pool = new Pool({ connectionString: testDatabaseUrl });
    try {
      const before = await pool.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
      );
      if (before.rows.length === 0) {
        const applied = await runMigrations(pool);
        assert.deepEqual(applied, [
          "001_initial_schema.sql",
          "002_seed_categories.sql",
          "003_transaction_soft_delete.sql",
        ]);
      } else {
        assert.ok(
          before.rows.some((table) => table.tablename === "schema_migrations"),
          "A non-empty integration database must already be managed by this migration runner.",
        );
        const applied = await runMigrations(pool);
        assert.ok(
          applied.length === 0 ||
            (applied.length === 1 && applied[0] === "003_transaction_soft_delete.sql"),
          "Only the new transaction migration may be applied to an existing test database.",
        );
      }
      assert.deepEqual(await runMigrations(pool), []);

      await seedCategories(pool);
      await seedCategories(pool);
      const categories = await pool.query<{ id: string; kind: string }>(
        "SELECT id, kind FROM categories ORDER BY sort_order",
      );
      assert.equal(categories.rowCount, 7);
      assert.deepEqual(categories.rows.map((category) => category.id), [
        "housing",
        "utilities",
        "shopping",
        "food",
        "transport",
        "other",
        "income",
      ]);
      assert.equal(categories.rows.at(-1)?.kind, "income");

      const app = buildApp({
        frontendOrigin: "http://localhost:3000",
        loggerEnabled: false,
        checkDatabase: async () => {
          await pool.query("SELECT 1");
        },
      });
      try {
        const readiness = await app.inject({ method: "GET", url: "/ready" });
        assert.equal(readiness.statusCode, 200);
        assert.deepEqual(readiness.json(), { status: "ready", database: "ok" });
      } finally {
        await app.close();
      }

      const email = `auth-${randomUUID()}@example.test`;
      const secondEmail = `account-owner-${randomUUID()}@example.test`;
      const password = "integration test password";
      const authApp = buildApp({
        frontendOrigin: "http://localhost:3000",
        authRepository: createPostgresAuthRepository(pool),
        accountRepository: createPostgresAccountRepository(pool),
        transactionRepository: createPostgresTransactionRepository(pool),
        dashboardRepository: createPostgresDashboardRepository(pool),
        sessionTtlSeconds: 7 * 24 * 60 * 60,
        loggerEnabled: false,
        checkDatabase: async () => {
          await pool.query("SELECT 1");
        },
      });
      try {
        const headers = { origin: "http://localhost:3000", "content-type": "application/json" };
        const register = () =>
          authApp.inject({
            method: "POST",
            url: "/api/v1/auth/register",
            headers,
            payload: { name: "Integration User", email, password },
          });
        const [registration, concurrentRegistration] = await Promise.all([register(), register()]);
        assert.equal(registration.statusCode, 200);
        assert.equal(concurrentRegistration.statusCode, 200);
        assert.deepEqual(concurrentRegistration.json(), registration.json());
        const storedUsers = await pool.query<{ id: string; password_hash: string }>(
          "SELECT id, password_hash FROM users WHERE email = $1",
          [email],
        );
        assert.equal(storedUsers.rowCount, 1);
        const userId = storedUsers.rows[0]!.id;
        assert.notEqual(storedUsers.rows[0]?.password_hash, password);
        assert.match(storedUsers.rows[0]!.password_hash, /^\$scrypt\$/);

        const login = await authApp.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          headers,
          payload: { email, password },
        });
        assert.equal(login.statusCode, 200);
        const cookieHeader = login.headers["set-cookie"];
        const cookie = Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader;
        if (typeof cookie !== "string") throw new Error("Login did not set a session cookie.");
        const token = cookie.split(";", 1)[0]!.split("=", 2)[1]!;
        const sessionTokenHash = createHash("sha256").update(token).digest("hex");
        const storedSession = await pool.query<{ token_hash: string; revoked_at: Date | null }>(
          "SELECT token_hash, revoked_at FROM sessions WHERE token_hash = $1",
          [sessionTokenHash],
        );
        assert.equal(storedSession.rows[0]?.token_hash, sessionTokenHash);
        assert.notEqual(storedSession.rows[0]?.token_hash, token);

        const secondRegistration = await authApp.inject({
          method: "POST",
          url: "/api/v1/auth/register",
          headers,
          payload: { name: "Other User", email: secondEmail, password },
        });
        assert.equal(secondRegistration.statusCode, 200);
        const secondLogin = await authApp.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          headers,
          payload: { email: secondEmail, password },
        });
        assert.equal(secondLogin.statusCode, 200);
        const secondCookieHeader = secondLogin.headers["set-cookie"];
        const secondCookie = Array.isArray(secondCookieHeader)
          ? secondCookieHeader[0]
          : secondCookieHeader;
        if (typeof secondCookie !== "string") {
          throw new Error("Second login did not set a session cookie.");
        }
        const secondToken = secondCookie.split(";", 1)[0]!.split("=", 2)[1]!;
        const secondUserResult = await pool.query<{ id: string }>(
          "SELECT id FROM users WHERE email = $1",
          [secondEmail],
        );
        const secondUserId = secondUserResult.rows[0]!.id;

        const currentUser = await authApp.inject({
          method: "GET",
          url: "/api/v1/auth/me",
          headers: { cookie: `spendwise_session=${token}` },
        });
        assert.equal(currentUser.statusCode, 200);
        assert.equal(currentUser.json().data.user.id, userId);

        const emptyAccounts = await authApp.inject({
          method: "GET",
          url: "/api/v1/accounts",
          headers: { cookie: `spendwise_session=${token}` },
        });
        assert.deepEqual(emptyAccounts.json(), { data: { accounts: [] } });
        const otherUserAccounts = await authApp.inject({
          method: "GET",
          url: "/api/v1/accounts",
          headers: { cookie: `spendwise_session=${secondToken}` },
        });
        assert.deepEqual(otherUserAccounts.json(), { data: { accounts: [] } });

        const accountName = "Cash'); DROP TABLE accounts;--";
        const createAccount = await authApp.inject({
          method: "POST",
          url: "/api/v1/accounts",
          headers: { ...headers, cookie: `spendwise_session=${token}` },
          payload: { name: accountName, type: "cash", openingBalanceMinor: 50_000 },
        });
        assert.equal(createAccount.statusCode, 201);
        const accountId = createAccount.json().data.account.id as string;
        assert.equal(createAccount.json().data.account.name, accountName);
        assert.equal(createAccount.json().data.account.currency, "VND");
        assert.equal(createAccount.json().data.account.openingBalanceMinor, 50_000);
        assert.equal("userId" in createAccount.json().data.account, false);
        const accountOwner = await pool.query<{ user_id: string }>(
          "SELECT user_id FROM accounts WHERE id = $1 AND user_id = $2",
          [accountId, userId],
        );
        assert.equal(accountOwner.rowCount, 1);
        assert.notEqual(accountOwner.rows[0]?.user_id, secondUserId);

        for (const [method, suffix, payload] of [
          ["GET", "", undefined],
          ["PATCH", "", { name: "Unauthorized update" }],
          ["DELETE", "", undefined],
        ] as const) {
          const response = await authApp.inject({
            method,
            url: `/api/v1/accounts/${accountId}${suffix}`,
            headers: {
              origin: "http://localhost:3000",
              cookie: `spendwise_session=${secondToken}`,
              ...(payload ? { "content-type": "application/json" } : {}),
            },
            ...(payload ? { payload } : {}),
          });
          assert.equal(response.statusCode, 404);
          assert.equal(response.json().error.code, "ACCOUNT_NOT_FOUND");
        }

        const [rename, updateBalance] = await Promise.all([
          authApp.inject({
            method: "PATCH",
            url: `/api/v1/accounts/${accountId}`,
            headers: { ...headers, cookie: `spendwise_session=${token}` },
            payload: { name: "Updated Cash" },
          }),
          authApp.inject({
            method: "PATCH",
            url: `/api/v1/accounts/${accountId}`,
            headers: { ...headers, cookie: `spendwise_session=${token}` },
            payload: { type: "wallet", openingBalanceMinor: 75_000 },
          }),
        ]);
        assert.equal(rename.statusCode, 200);
        assert.equal(updateBalance.statusCode, 200);
        const updatedAccount = await authApp.inject({
          method: "GET",
          url: `/api/v1/accounts/${accountId}`,
          headers: { cookie: `spendwise_session=${token}` },
        });
        assert.equal(updatedAccount.statusCode, 200);
        assert.equal(updatedAccount.json().data.account.name, "Updated Cash");
        assert.equal(updatedAccount.json().data.account.type, "wallet");
        assert.equal(updatedAccount.json().data.account.openingBalanceMinor, 75_000);

        const secondUserAccountResponse = await authApp.inject({
          method: "POST",
          url: "/api/v1/accounts",
          headers: { ...headers, cookie: `spendwise_session=${secondToken}` },
          payload: { name: "Other user's cash", type: "cash" },
        });
        assert.equal(secondUserAccountResponse.statusCode, 201);
        const secondUserAccountId = secondUserAccountResponse.json().data.account.id as string;
        const transactionHeaders = { ...headers, cookie: `spendwise_session=${token}` };
        const createTransaction = (payload: Record<string, unknown>) =>
          authApp.inject({
            method: "POST",
            url: "/api/v1/transactions",
            headers: transactionHeaders,
            payload,
          });
        const transactionPayload = {
          accountId,
          categoryId: "other",
          type: "expense",
          title: "Lunch",
          amountMinor: 125,
          transactionDate: "2025-03-19",
        };
        const createdTransaction = await createTransaction(transactionPayload);
        const secondTransaction = await createTransaction({
          ...transactionPayload,
          title: "Bus fare",
          amountMinor: 250,
          transactionDate: "2025-03-20",
        });
        assert.equal(createdTransaction.statusCode, 201);
        assert.equal(createdTransaction.json().data.transaction.currency, "VND");
        assert.equal(secondTransaction.statusCode, 201);
        const transactionId = createdTransaction.json().data.transaction.id as string;
        const secondTransactionId = secondTransaction.json().data.transaction.id as string;

        const fetchedTransaction = await authApp.inject({
          method: "GET",
          url: `/api/v1/transactions/${transactionId}`,
          headers: { cookie: `spendwise_session=${token}` },
        });
        assert.equal(fetchedTransaction.statusCode, 200);
        assert.equal(fetchedTransaction.json().data.transaction.id, transactionId);
        const otherUserTransaction = await authApp.inject({
          method: "GET",
          url: `/api/v1/transactions/${transactionId}`,
          headers: { cookie: `spendwise_session=${secondToken}` },
        });
        assert.equal(otherUserTransaction.statusCode, 404);
        const foreignAccountTransaction = await createTransaction({
          ...transactionPayload,
          accountId: secondUserAccountId,
        });
        assert.equal(foreignAccountTransaction.statusCode, 400);
        assert.equal(foreignAccountTransaction.json().error.code, "INVALID_ACCOUNT");
        const incompatibleCategory = await createTransaction({
          ...transactionPayload,
          categoryId: "income",
        });
        assert.equal(incompatibleCategory.statusCode, 400);
        assert.equal(incompatibleCategory.json().error.code, "INVALID_CATEGORY");

        await assert.rejects(
          pool.query(
            `INSERT INTO transactions
               (user_id, id, account_id, type, title, note, amount_minor, currency, transaction_date, category_id)
             VALUES ($1, $2, $3, 'expense', 'Foreign account', '', 125, 'VND', CURRENT_DATE, 'other')`,
            [userId, randomUUID(), secondUserAccountId],
          ),
          (error: unknown) =>
            error instanceof Error &&
            "code" in error &&
            error.code === "23503",
        );

        const patchedTransaction = await authApp.inject({
          method: "PATCH",
          url: `/api/v1/transactions/${transactionId}`,
          headers: transactionHeaders,
          payload: {
            title: "Updated lunch",
            note: "integration update",
            amountMinor: 500,
            transactionDate: "2025-03-21",
          },
        });
        assert.equal(patchedTransaction.statusCode, 200);
        assert.equal(patchedTransaction.json().data.transaction.amountMinor, 500);
        const foreignUpdate = await authApp.inject({
          method: "PATCH",
          url: `/api/v1/transactions/${transactionId}`,
          headers: { ...headers, cookie: `spendwise_session=${secondToken}` },
          payload: { title: "Unauthorized update" },
        });
        assert.equal(foreignUpdate.statusCode, 404);

        const transactionPage = await authApp.inject({
          method: "GET",
          url: "/api/v1/transactions?page=2&limit=1&type=expense&categoryId=other&from=2025-03-01&to=2025-03-31",
          headers: { cookie: `spendwise_session=${token}` },
        });
        assert.equal(transactionPage.statusCode, 200);
        assert.equal(transactionPage.json().data.pagination.total, 2);
        assert.equal(transactionPage.json().data.transactions[0].id, secondTransactionId);
        assert.equal(transactionPage.json().data.pagination.totalPages, 2);

        const archive = await authApp.inject({
          method: "DELETE",
          url: `/api/v1/accounts/${accountId}`,
          headers: { origin: "http://localhost:3000", cookie: `spendwise_session=${secondToken}` },
        });
        assert.equal(archive.statusCode, 404);
        const ownerArchive = await authApp.inject({
          method: "DELETE",
          url: `/api/v1/accounts/${accountId}`,
          headers: { origin: "http://localhost:3000", cookie: `spendwise_session=${token}` },
        });
        assert.equal(ownerArchive.statusCode, 200);
        assert.ok(ownerArchive.json().data.account.archivedAt);
        const inactiveAccountTransaction = await createTransaction(transactionPayload);
        assert.equal(inactiveAccountTransaction.statusCode, 400);
        assert.equal(inactiveAccountTransaction.json().error.code, "INVALID_ACCOUNT");
        const retainedTransaction = await pool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM transactions WHERE user_id = $1 AND account_id = $2",
          [userId, accountId],
        );
        assert.equal(retainedTransaction.rows[0]?.count, "2");
        const activeAccounts = await authApp.inject({
          method: "GET",
          url: "/api/v1/accounts",
          headers: { cookie: `spendwise_session=${token}` },
        });
        assert.deepEqual(activeAccounts.json(), { data: { accounts: [] } });

        const dashboardAccountResponse = await authApp.inject({
          method: "POST",
          url: "/api/v1/accounts",
          headers: { ...headers, cookie: `spendwise_session=${token}` },
          payload: { name: "Dashboard active", type: "bank", openingBalanceMinor: 50_000 },
        });
        assert.equal(dashboardAccountResponse.statusCode, 201);
        const dashboardAccountId = dashboardAccountResponse.json().data.account.id as string;
        const createDashboardTransaction = (payload: Record<string, unknown>, cookie = token) =>
          authApp.inject({
            method: "POST",
            url: "/api/v1/transactions",
            headers: { ...headers, cookie: `spendwise_session=${cookie}` },
            payload,
          });
        const dashboardExpense = await createDashboardTransaction({
          accountId: dashboardAccountId,
          categoryId: "other",
          type: "expense",
          title: "Dashboard expense",
          amountMinor: 200,
          transactionDate: "2025-03-22",
        });
        const dashboardIncome = await createDashboardTransaction({
          accountId: dashboardAccountId,
          categoryId: "income",
          type: "income",
          title: "Dashboard income",
          amountMinor: 1500,
          transactionDate: "2025-03-22",
        });
        assert.equal(dashboardExpense.statusCode, 201);
        assert.equal(dashboardIncome.statusCode, 201);

        await pool.query("UPDATE transactions SET status = 'needs_review' WHERE user_id = $1 AND id = $2", [
          userId,
          secondTransactionId,
        ]);
        const processingIds: string[] = [];
        for (let day = 1; day <= 12; day += 1) {
          const id = randomUUID();
          processingIds.push(id);
          await pool.query(
            `INSERT INTO transactions
               (user_id, id, account_id, type, title, note, amount_minor, currency, transaction_date, category_id, status)
             VALUES ($1, $2, $3, 'expense', 'Pending entry', '', 1, 'VND', $4::date, 'other', 'processing')`,
            [userId, id, dashboardAccountId, `2025-03-${String(day).padStart(2, "0")}`],
          );
        }
        const latestProcessingId = randomUUID();
        processingIds.push(latestProcessingId);
        await pool.query(
          `INSERT INTO transactions
             (user_id, id, account_id, type, title, note, amount_minor, currency, transaction_date, category_id, status)
           VALUES ($1, $2, $3, 'expense', 'Pending latest', '', 10000, 'VND', '2025-03-25', 'other', 'processing')`,
          [userId, latestProcessingId, dashboardAccountId],
        );

        const deletedDashboardTransaction = await createDashboardTransaction({
          accountId: dashboardAccountId,
          categoryId: "other",
          type: "expense",
          title: "Deleted dashboard expense",
          amountMinor: 7000,
          transactionDate: "2025-03-23",
        });
        assert.equal(deletedDashboardTransaction.statusCode, 201);
        const deletedDashboardId =
          deletedDashboardTransaction.json().data.transaction.id as string;
        const hideDashboardTransaction = await authApp.inject({
          method: "DELETE",
          url: `/api/v1/transactions/${deletedDashboardId}`,
          headers: { origin: "http://localhost:3000", cookie: `spendwise_session=${token}` },
        });
        assert.equal(hideDashboardTransaction.statusCode, 204);

        const archivedBalanceAccountResponse = await authApp.inject({
          method: "POST",
          url: "/api/v1/accounts",
          headers: { ...headers, cookie: `spendwise_session=${token}` },
          payload: { name: "Archived dashboard", type: "cash", openingBalanceMinor: 20_000 },
        });
        assert.equal(archivedBalanceAccountResponse.statusCode, 201);
        const archivedBalanceAccountId =
          archivedBalanceAccountResponse.json().data.account.id as string;
        const archivedIncome = await createDashboardTransaction({
          accountId: archivedBalanceAccountId,
          categoryId: "income",
          type: "income",
          title: "Archived account income",
          amountMinor: 500,
          transactionDate: "2025-03-24",
        });
        assert.equal(archivedIncome.statusCode, 201);
        const archivedBalance = await authApp.inject({
          method: "DELETE",
          url: `/api/v1/accounts/${archivedBalanceAccountId}`,
          headers: { origin: "http://localhost:3000", cookie: `spendwise_session=${token}` },
        });
        assert.equal(archivedBalance.statusCode, 200);
        await pool.query(
          `INSERT INTO transactions
             (user_id, id, account_id, type, title, note, amount_minor, currency, transaction_date, category_id)
           VALUES
             ($1, $2, $3, 'income', 'Prior active income', '', 1000, 'VND', '2025-02-28', 'income'),
             ($1, $4, $5, 'income', 'Prior archived income', '', 90000, 'VND', '2025-02-28', 'income')`,
          [
            userId,
            randomUUID(),
            dashboardAccountId,
            randomUUID(),
            archivedBalanceAccountId,
          ],
        );

        const emptyDashboard = await authApp.inject({
          method: "GET",
          url: "/api/v1/dashboard/summary",
          headers: { cookie: `spendwise_session=${secondToken}` },
        });
        assert.equal(emptyDashboard.statusCode, 200);
        const currentMonth = getCurrentMonthRange("Asia/Ho_Chi_Minh");
        assert.deepEqual(emptyDashboard.json().data.range, {
          ...currentMonth,
          timezone: "Asia/Ho_Chi_Minh",
        });
        assert.deepEqual(emptyDashboard.json().data.overview, {
          incomeMinor: "0",
          expenseMinor: "0",
          netMinor: "0",
        });
        assert.equal(emptyDashboard.json().data.accountBalanceMinor, "0");
        assert.deepEqual(emptyDashboard.json().data.trends, []);
        assert.deepEqual(emptyDashboard.json().data.expenseCategories, []);
        assert.deepEqual(emptyDashboard.json().data.recentTransactions, []);

        const dashboardOtherUserTransaction = await createDashboardTransaction(
          {
            accountId: secondUserAccountId,
            categoryId: "income",
            type: "income",
            title: "Other user's income",
            amountMinor: 900_000,
            transactionDate: "2025-03-23",
          },
          secondToken,
        );
        assert.equal(dashboardOtherUserTransaction.statusCode, 201);
        const otherUserTransactionId =
          dashboardOtherUserTransaction.json().data.transaction.id as string;

        const dashboard = await authApp.inject({
          method: "GET",
          url: "/api/v1/dashboard/summary?from=2025-03-01&to=2025-03-31",
          headers: { cookie: `spendwise_session=${token}` },
        });
        assert.equal(dashboard.statusCode, 200);
        assert.deepEqual(dashboard.json().data.overview, {
          incomeMinor: "2000",
          expenseMinor: "700",
          netMinor: "1300",
        });
        assert.equal(dashboard.json().data.currency, "VND");
        assert.equal(dashboard.json().data.accountBalanceMinor, "52300");
        assert.deepEqual(
          dashboard.json().data.trends.map(
            (trend: { date: string; incomeMinor: string; expenseMinor: string }) => trend,
          ),
          [
            { date: "2025-03-21", incomeMinor: "0", expenseMinor: "500" },
            { date: "2025-03-22", incomeMinor: "1500", expenseMinor: "200" },
            { date: "2025-03-24", incomeMinor: "500", expenseMinor: "0" },
          ],
        );
        assert.deepEqual(dashboard.json().data.expenseCategories, [
          { categoryId: "other", name: "Other", amountMinor: "700" },
        ]);
        const recentTransactions = dashboard.json().data.recentTransactions;
        assert.equal(recentTransactions.length, 10);
        assert.equal(recentTransactions[0].id, latestProcessingId);
        assert.deepEqual(
          recentTransactions.map((transaction: { transactionDate: string }) =>
            transaction.transactionDate,
          ),
          [...recentTransactions]
            .map((transaction: { transactionDate: string }) => transaction.transactionDate)
            .sort()
            .reverse(),
        );
        assert.ok(
          recentTransactions.some(
            (transaction: { id: string; status: string }) =>
              transaction.id === secondTransactionId && transaction.status === "needs_review",
          ),
        );
        assert.ok(
          recentTransactions.some(
            (transaction: { accountId: string; accountName: string }) =>
              transaction.accountId === archivedBalanceAccountId &&
              transaction.accountName === "Archived dashboard",
          ),
        );
        assert.ok(
          recentTransactions.some(
            (transaction: { id: string; status: string }) =>
              processingIds.includes(transaction.id) && transaction.status === "processing",
          ),
        );
        assert.ok(
          recentTransactions.every(
            (transaction: { id: string }) =>
              transaction.id !== deletedDashboardId &&
              transaction.id !== otherUserTransactionId,
          ),
        );

        const archivedAccountUpdate = await authApp.inject({
          method: "PATCH",
          url: `/api/v1/transactions/${secondTransactionId}`,
          headers: transactionHeaders,
          payload: { accountId },
        });
        assert.equal(archivedAccountUpdate.statusCode, 400);
        assert.equal(archivedAccountUpdate.json().error.code, "INVALID_ACCOUNT");

        const archivedTransactionEdit = await authApp.inject({
          method: "PATCH",
          url: `/api/v1/transactions/${secondTransactionId}`,
          headers: transactionHeaders,
          payload: { title: "Historical transaction" },
        });
        assert.equal(archivedTransactionEdit.statusCode, 200);

        const deletedTransaction = await authApp.inject({
          method: "DELETE",
          url: `/api/v1/transactions/${transactionId}`,
          headers: { origin: "http://localhost:3000", cookie: `spendwise_session=${token}` },
        });
        assert.equal(deletedTransaction.statusCode, 204);
        const repeatedDelete = await authApp.inject({
          method: "DELETE",
          url: `/api/v1/transactions/${transactionId}`,
          headers: { origin: "http://localhost:3000", cookie: `spendwise_session=${token}` },
        });
        assert.equal(repeatedDelete.statusCode, 204);
        const hiddenDeletedTransaction = await authApp.inject({
          method: "GET",
          url: `/api/v1/transactions/${transactionId}`,
          headers: { cookie: `spendwise_session=${token}` },
        });
        assert.equal(hiddenDeletedTransaction.statusCode, 404);
        const deletedRow = await pool.query<{ deleted_at: Date | null }>(
          "SELECT deleted_at FROM transactions WHERE user_id = $1 AND id = $2",
          [userId, transactionId],
        );
        assert.ok(deletedRow.rows[0]?.deleted_at);
        const remainingTransactions = await authApp.inject({
          method: "GET",
          url: "/api/v1/transactions",
          headers: { cookie: `spendwise_session=${token}` },
        });
        const activeTransactionCount = await pool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM transactions WHERE user_id = $1 AND deleted_at IS NULL",
          [userId],
        );
        assert.equal(
          remainingTransactions.json().data.pagination.total,
          Number(activeTransactionCount.rows[0]?.count),
        );

        const logout = await authApp.inject({
          method: "POST",
          url: "/api/v1/auth/logout",
          headers: { origin: "http://localhost:3000", cookie: `spendwise_session=${token}` },
        });
        assert.equal(logout.statusCode, 200);
        const afterLogout = await pool.query<{ revoked_at: Date | null }>(
          "SELECT revoked_at FROM sessions WHERE token_hash = $1",
          [sessionTokenHash],
        );
        assert.ok(afterLogout.rows[0]?.revoked_at);
        assert.equal(
          (
            await authApp.inject({
              method: "GET",
              url: "/api/v1/auth/me",
              headers: { cookie: `spendwise_session=${token}` },
            })
          ).statusCode,
          401,
        );
      } finally {
        await authApp.close();
        await pool.query(
          "DELETE FROM transactions WHERE user_id IN (SELECT id FROM users WHERE email = ANY($1::text[]))",
          [[email, secondEmail]],
        );
        await pool.query(
          "DELETE FROM users WHERE email = ANY($1::text[])",
          [[email, secondEmail]],
        );
      }
    } finally {
      await pool.end();
    }
  },
);
