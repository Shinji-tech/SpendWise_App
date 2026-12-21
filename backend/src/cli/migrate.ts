import "../config/load-env.js";
import { loadConfig } from "../config/env.js";
import { createPool } from "../db/pool.js";
import { runMigrations } from "../db/migrate.js";

const pool = createPool(loadConfig().databaseUrl);

try {
  const applied = await runMigrations(pool);
  if (applied.length === 0) {
    console.info("Database schema is already up to date.");
  } else {
    console.info(`Applied migrations: ${applied.join(", ")}`);
  }
} catch (error) {
  console.error("Database migration failed.");
  process.exitCode = 1;
} finally {
  await pool.end();
}
