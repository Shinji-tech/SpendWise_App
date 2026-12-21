import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "./app.js";

test("health reports process liveness without querying PostgreSQL", async () => {
  let databaseChecks = 0;
  const app = buildApp({
    frontendOrigin: "http://localhost:3000",
    checkDatabase: async () => {
      databaseChecks += 1;
    },
    loggerEnabled: false,
  });

  try {
    const response = await app.inject({ method: "GET", url: "/health" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { status: "ok" });
    assert.equal(databaseChecks, 0);
  } finally {
    await app.close();
  }
});

test("readiness reports ready only after the database check succeeds", async () => {
  let databaseChecks = 0;
  const app = buildApp({
    frontendOrigin: "http://localhost:3000",
    checkDatabase: async () => {
      databaseChecks += 1;
    },
    loggerEnabled: false,
  });

  try {
    const response = await app.inject({ method: "GET", url: "/ready" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { status: "ready", database: "ok" });
    assert.equal(databaseChecks, 1);
  } finally {
    await app.close();
  }
});

test("readiness returns 503 without leaking database error details", async () => {
  const app = buildApp({
    frontendOrigin: "http://localhost:3000",
    checkDatabase: async () => {
      throw new Error("private connection detail");
    },
    loggerEnabled: false,
  });

  try {
    const response = await app.inject({ method: "GET", url: "/ready" });
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), { status: "not_ready", database: "unavailable" });
    assert.equal(response.body.includes("private connection detail"), false);
  } finally {
    await app.close();
  }
});

test("CORS allows only the configured frontend origin", async () => {
  const app = buildApp({
    frontendOrigin: "http://localhost:3000",
    checkDatabase: async () => undefined,
    loggerEnabled: false,
  });

  try {
    const allowed = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "http://localhost:3000" },
    });
    const denied = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://untrusted.example" },
    });
    assert.equal(allowed.headers["access-control-allow-origin"], "http://localhost:3000");
    assert.equal(allowed.headers["access-control-allow-credentials"], "true");
    assert.equal(denied.headers["access-control-allow-origin"], undefined);
  } finally {
    await app.close();
  }
});
