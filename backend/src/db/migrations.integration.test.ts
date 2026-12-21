import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import test from "node:test";
import { buildApp } from "../app.js";
import { createPostgresAccountRepository } from "../accounts/repository.js";
import { createPostgresAuthRepository } from "../auth/repository.js";
import { createPostgresTransactionRepository } from "../transactions/repository.js";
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
        assert.equal(remainingTransactions.json().data.pagination.total, 1);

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
