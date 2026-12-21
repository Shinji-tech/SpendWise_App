import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import test from "node:test";
import { buildApp } from "../app.js";
import { createPostgresAuthRepository } from "../auth/repository.js";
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
        assert.deepEqual(applied, ["001_initial_schema.sql", "002_seed_categories.sql"]);
      } else {
        assert.ok(
          before.rows.some((table) => table.tablename === "schema_migrations"),
          "A non-empty integration database must already be managed by this migration runner.",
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
      const password = "integration test password";
      const authApp = buildApp({
        frontendOrigin: "http://localhost:3000",
        authRepository: createPostgresAuthRepository(pool),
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

        const currentUser = await authApp.inject({
          method: "GET",
          url: "/api/v1/auth/me",
          headers: { cookie: `spendwise_session=${token}` },
        });
        assert.equal(currentUser.statusCode, 200);
        assert.equal(currentUser.json().data.user.id, userId);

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
        await pool.query("DELETE FROM users WHERE email = $1", [email]);
      }
    } finally {
      await pool.end();
    }
  },
);
