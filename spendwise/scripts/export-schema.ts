/** Writes db/schema.sql: every migration in order, ready to paste into the Supabase SQL editor. `npx tsx scripts/export-schema.ts` */
import fs from "node:fs";
import { MIGRATIONS } from "../src/server/schema";

const out = [
  "-- SpendWise database schema (PostgreSQL). GENERATED from src/server/schema.ts: edit that file, not this one.",
  "-- You normally don't need to run this: the app creates and updates the tables by itself.",
  "-- To do it by hand instead, paste everything below into Supabase > SQL Editor and run it once.",
  "",
  "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at BIGINT NOT NULL);",
  "",
  ...MIGRATIONS.flatMap((m, i) => [`-- ===== migration ${i + 1} =====`, m.trim(), `INSERT INTO schema_migrations (version, applied_at) VALUES (${i + 1}, (extract(epoch from now()) * 1000)::bigint);`, ""]),
].join("\n");
fs.mkdirSync("db", { recursive: true });
fs.writeFileSync("db/schema.sql", out);
console.log("wrote db/schema.sql");
