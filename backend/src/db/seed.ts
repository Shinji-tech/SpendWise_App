import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

const CATEGORY_SEED_PATH = fileURLToPath(
  new URL("../../migrations/002_seed_categories.sql", import.meta.url),
);

export async function seedCategories(pool: Pool): Promise<void> {
  const sql = await readFile(CATEGORY_SEED_PATH, "utf8");
  await pool.query(sql);
}
