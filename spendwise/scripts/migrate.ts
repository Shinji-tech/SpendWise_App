/** Creates / updates the database tables: `npm run db:migrate`. The app also does this by itself on first use. */
import "./load-env";
import { closeDb, migrate } from "../src/server/db";

migrate()
  .then((n) => console.log(n ? `Applied ${n} migration(s).` : "Database is up to date."))
  .catch((err) => {
    console.error("Migration failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
