import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { Pool } from "pg";

const MIGRATIONS_DIRECTORY = fileURLToPath(new URL("../../migrations/", import.meta.url));
const ADVISORY_LOCK_KEY = 738_194_625_107;

type MigrationFile = {
  version: string;
  checksum: string;
  sql: string;
};

async function loadMigrationFiles(directory: string): Promise<MigrationFile[]> {
  const names = (await readdir(directory))
    .filter((name) => /^\d{3}_[a-z0-9_-]+\.sql$/i.test(name))
    .sort();

  const migrations: MigrationFile[] = [];
  for (const version of names) {
    const sql = await readFile(join(directory, version), "utf8");
    if (!sql.trim()) throw new Error(`Migration ${version} is empty.`);
    migrations.push({
      version,
      checksum: createHash("sha256").update(sql).digest("hex"),
      sql,
    });
  }
  return migrations;
}

export async function runMigrations(pool: Pool, directory = MIGRATIONS_DIRECTORY): Promise<string[]> {
  const migrations = await loadMigrationFiles(directory);
  const client = await pool.connect();
  let lockAcquired = false;
  const appliedNow: string[] = [];

  try {
    await client.query("SELECT pg_advisory_lock($1::bigint)", [ADVISORY_LOCK_KEY]);
    lockAcquired = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        checksum CHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    for (const migration of migrations) {
      const result = await client.query<{ checksum: string }>(
        "SELECT checksum FROM schema_migrations WHERE version = $1",
        [migration.version],
      );
      const applied = result.rows[0];
      if (applied) {
        if (applied.checksum !== migration.checksum) {
          throw new Error(`Applied migration ${migration.version} has changed; add a new migration instead.`);
        }
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await client.query(
          "INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)",
          [migration.version, migration.checksum],
        );
        await client.query("COMMIT");
        appliedNow.push(migration.version);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }

    return appliedNow;
  } finally {
    try {
      if (lockAcquired) await client.query("SELECT pg_advisory_unlock($1::bigint)", [ADVISORY_LOCK_KEY]);
    } finally {
      client.release();
    }
  }
}
