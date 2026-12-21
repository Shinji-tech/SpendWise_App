import "./config/load-env.js";
import { buildApp } from "./app.js";
import { loadConfig } from "./config/env.js";
import { createPool } from "./db/pool.js";
import { createPostgresAuthRepository } from "./auth/repository.js";
import { createPostgresAccountRepository } from "./accounts/repository.js";
import { createPostgresTransactionRepository } from "./transactions/repository.js";
import { createPostgresDashboardRepository } from "./dashboard/repository.js";

const config = loadConfig();
const pool = createPool(config.databaseUrl);
const app = buildApp({
  frontendOrigin: config.frontendOrigin,
  authRepository: createPostgresAuthRepository(pool),
  accountRepository: createPostgresAccountRepository(pool),
  transactionRepository: createPostgresTransactionRepository(pool),
  dashboardRepository: createPostgresDashboardRepository(pool),
  sessionTtlSeconds: config.sessionTtlSeconds,
  secureCookies: config.secureCookies,
  logLevel: config.logLevel,
  checkDatabase: async () => {
    await pool.query("SELECT 1");
  },
});

pool.on("error", () => {
  app.log.error("Unexpected PostgreSQL pool error.");
});

app.addHook("onClose", async () => {
  await pool.end();
});

const shutdown = async (signal: NodeJS.Signals) => {
  app.log.info({ signal }, "Shutting down backend.");
  await app.close();
};

process.once("SIGINT", () => {
  void shutdown("SIGINT");
});
process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});

try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.error(
    { errorType: error instanceof Error ? error.name : "unknown" },
    "Backend failed to start.",
  );
  await app.close();
  process.exitCode = 1;
}
