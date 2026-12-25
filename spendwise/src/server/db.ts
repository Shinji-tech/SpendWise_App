import { Pool, types, type PoolClient } from "pg";
import { DATABASE_URL, DB_POOL_MAX } from "./config";
import { MIGRATIONS } from "./schema";

// node-postgres returns BIGINT and NUMERIC as strings. Every number we store (đồng, milliseconds, counts) is far below 2^53.
types.setTypeParser(20, (v) => Number(v));
types.setTypeParser(1700, (v) => Number(v));
// DATE columns come back as the plain text "YYYY-MM-DD" (the default would be a JavaScript Date, which shifts with time zones).
types.setTypeParser(1082, (v) => v);

export type Row = Record<string, unknown>;

/** The small query API every server module uses. Both the pool and a transaction implement it. */
export interface Db {
  /** All rows. Use `?` for parameters. */
  all<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  /** The first row, or undefined. */
  get<T = Row>(sql: string, params?: unknown[]): Promise<T | undefined>;
  /** Runs a write; `changes` is how many rows it touched. */
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
}

/* ---------- SQL text → what Postgres wants ---------- */

const translated = new Map<string, string>();

/**
 * Lets the code write `?` for parameters and camelCase column aliases (`AS unitPrice`):
 * `?` becomes `$1, $2, …` (outside quoted text) and a mixed-case alias is quoted so Postgres keeps its capitals.
 */
export function toPgSql(sql: string): string {
  const hit = translated.get(sql);
  if (hit) return hit;
  let out = "";
  let n = 0;
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
    } else if (ch === "?") {
      out += `$${++n}`;
    } else out += ch;
  }
  out = out.replace(/\bAS\s+([A-Za-z_][A-Za-z0-9_]*)\b/g, (m, id: string) => (/[a-z]/.test(id) && /[A-Z]/.test(id) ? `AS "${id}"` : m));
  if (translated.size > 500) translated.clear();
  translated.set(sql, out);
  return out;
}

/* ---------- connection ---------- */

type Globals = { __swPool?: Pool; __swReady?: Promise<void> | null };
const g = globalThis as unknown as Globals;

function makePool(): Pool {
  if (!DATABASE_URL) {
    throw new Error("DATABASE_URL is not set. Put your PostgreSQL (Supabase) connection string in .env.local, see README.");
  }
  const url = new URL(DATABASE_URL);
  const local = ["localhost", "127.0.0.1", "::1", "db", "postgres"].includes(url.hostname);
  const mode = url.searchParams.get("sslmode");
  url.searchParams.delete("sslmode"); // we decide below; newer drivers treat "require" as "verify-full"
  const wantSsl = process.env.DATABASE_SSL ? process.env.DATABASE_SSL !== "false" : !local && mode !== "disable";
  const ca = process.env.DATABASE_SSL_CA?.replace(/\\n/g, "\n");
  const pool = new Pool({
    connectionString: url.toString(),
    max: DB_POOL_MAX,
    idleTimeoutMillis: 10_000, // serverless: don't hold connections open for long
    connectionTimeoutMillis: 10_000,
    // Encrypted always. Verified against the CA when DATABASE_SSL_CA is given (strict); otherwise encrypted only.
    ssl: wantSsl ? (ca ? { ca } : { rejectUnauthorized: false }) : undefined,
    application_name: "spendwise",
  });
  pool.on("error", (err) => console.error("[db] idle connection error:", err.message));
  return pool;
}

function pool(): Pool {
  return (g.__swPool ??= makePool());
}

/** Applies any migrations that haven't run yet. A lock makes simultaneous cold starts take turns. */
export async function migrate(): Promise<number> {
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(727274)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at BIGINT NOT NULL)");
    const cur = Number((await client.query("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations")).rows[0].v);
    for (let v = cur; v < MIGRATIONS.length; v++) {
      await client.query(MIGRATIONS[v]);
      await client.query("INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)", [v + 1, Date.now()]);
    }
    await client.query("COMMIT");
    return MIGRATIONS.length - cur;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

function ready(): Promise<void> {
  if (!g.__swReady) {
    g.__swReady = migrate().then(
      () => undefined,
      (err) => {
        g.__swReady = null; // try again on the next request
        throw err;
      },
    );
  }
  return g.__swReady;
}

/* ---------- query helpers ---------- */

type Runner = { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }> };

function wrap(run: () => Promise<Runner>, release?: (r: Runner) => void): Db {
  const exec = async (sql: string, params: unknown[] = []) => {
    const r = await run();
    try {
      return await r.query(toPgSql(sql), params);
    } finally {
      release?.(r);
    }
  };
  return {
    async all<T>(sql: string, params?: unknown[]) {
      return (await exec(sql, params)).rows as T[];
    },
    async get<T>(sql: string, params?: unknown[]) {
      return (await exec(sql, params)).rows[0] as T | undefined;
    },
    async run(sql: string, params?: unknown[]) {
      return { changes: (await exec(sql, params)).rowCount ?? 0 };
    },
  };
}

/** Plain queries on the shared pool. */
export const db: Db = wrap(async () => {
  await ready();
  return pool();
});

/**
 * Runs `fn` in one database transaction: everything inside either happens or none of it does.
 * Use the `t` it receives (not `db`) for every query inside.
 */
export async function transaction<T>(fn: (t: Db) => Promise<T>): Promise<T> {
  await ready();
  const client: PoolClient = await pool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(wrap(async () => client));
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** For scripts and tests: close every connection. */
export async function closeDb(): Promise<void> {
  const p = g.__swPool;
  g.__swPool = undefined;
  g.__swReady = null;
  await p?.end();
}
