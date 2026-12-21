import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "./env.js";

const validEnv = {
  DATABASE_URL: "postgresql://spendwise:local-only@127.0.0.1:5432/spendwise",
};

test("loads safe backend defaults and explicit PostgreSQL configuration", () => {
  assert.deepEqual(loadConfig(validEnv), {
    databaseUrl: validEnv.DATABASE_URL,
    host: "127.0.0.1",
    port: 4000,
    logLevel: "info",
    frontendOrigin: "http://localhost:3000",
    sessionTtlSeconds: 7 * 24 * 60 * 60,
    secureCookies: false,
  });
});

test("rejects a missing or non-PostgreSQL database URL", () => {
  assert.throws(() => loadConfig({}), /DATABASE_URL is required/);
  assert.throws(
    () => loadConfig({ DATABASE_URL: "https://example.test/db" }),
    /PostgreSQL connection URL/,
  );
});

test("rejects invalid ports and wildcard frontend origins", () => {
  assert.throws(() => loadConfig({ ...validEnv, PORT: "70000" }), /PORT must be an integer/);
  assert.throws(() => loadConfig({ ...validEnv, FRONTEND_ORIGIN: "*" }), /not '\*'/);
});

test("configures bounded session lifetime and secure cookies in production", () => {
  assert.equal(loadConfig({ ...validEnv, SESSION_TTL_DAYS: "14" }).sessionTtlSeconds, 14 * 86400);
  assert.equal(loadConfig({ ...validEnv, NODE_ENV: "production" }).secureCookies, true);
  assert.throws(
    () => loadConfig({ ...validEnv, SESSION_TTL_DAYS: "31" }),
    /SESSION_TTL_DAYS must be an integer/,
  );
});
