export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";

export type BackendConfig = {
  databaseUrl: string;
  host: string;
  port: number;
  logLevel: LogLevel;
  frontendOrigin: string;
  sessionTtlSeconds: number;
  secureCookies: boolean;
};

const LOG_LEVELS = new Set<LogLevel>(["fatal", "error", "warn", "info", "debug", "trace", "silent"]);

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 4000;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  return port;
}

function parseFrontendOrigin(value: string | undefined): string {
  const origin = value ?? "http://localhost:3000";
  if (origin === "*") throw new Error("FRONTEND_ORIGIN must be one explicit origin, not '*'.");

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new Error("FRONTEND_ORIGIN must be a valid HTTP(S) origin.");
  }

  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.origin !== origin.replace(/\/$/, "") ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error("FRONTEND_ORIGIN must contain only one HTTP(S) origin.");
  }
  return parsed.origin;
}

function parseSessionTtlSeconds(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 7 * 24 * 60 * 60;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    throw new Error("SESSION_TTL_DAYS must be an integer between 1 and 30.");
  }
  return days * 24 * 60 * 60;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BackendConfig {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");

  let parsedDatabaseUrl: URL;
  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
  }
  if (!["postgres:", "postgresql:"].includes(parsedDatabaseUrl.protocol)) {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
  }
  if (!parsedDatabaseUrl.hostname || !parsedDatabaseUrl.pathname.slice(1)) {
    throw new Error("DATABASE_URL must identify a PostgreSQL host and database.");
  }

  const logLevelText = env.LOG_LEVEL ?? "info";
  if (!LOG_LEVELS.has(logLevelText as LogLevel)) {
    throw new Error(`LOG_LEVEL must be one of: ${[...LOG_LEVELS].join(", ")}.`);
  }

  return {
    databaseUrl,
    host: env.HOST?.trim() || "127.0.0.1",
    port: parsePort(env.PORT),
    logLevel: logLevelText as LogLevel,
    frontendOrigin: parseFrontendOrigin(env.FRONTEND_ORIGIN),
    sessionTtlSeconds: parseSessionTtlSeconds(env.SESSION_TTL_DAYS),
    secureCookies: env.NODE_ENV === "production",
  };
}
