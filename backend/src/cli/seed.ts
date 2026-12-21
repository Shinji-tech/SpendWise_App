import "../config/load-env.js";
import { loadConfig } from "../config/env.js";
import { createPool } from "../db/pool.js";
import { seedCategories } from "../db/seed.js";

const pool = createPool(loadConfig().databaseUrl);

try {
  await seedCategories(pool);
  console.info("Fixed transaction categories are seeded.");
} catch (error) {
  console.error("Category seeding failed.");
  process.exitCode = 1;
} finally {
  await pool.end();
}
