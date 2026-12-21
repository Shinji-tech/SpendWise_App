import { randomUUID } from "node:crypto";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { registerAccountRoutes } from "./accounts/routes.js";
import type { AccountRepository } from "./accounts/repository.js";
import { registerAuthRoutes } from "./auth/routes.js";
import type { AuthRepository } from "./auth/repository.js";
import type { LogLevel } from "./config/env.js";
import { registerTransactionRoutes } from "./transactions/routes.js";
import type { TransactionRepository } from "./transactions/repository.js";
import { registerDashboardRoutes } from "./dashboard/routes.js";
import type { DashboardRepository } from "./dashboard/repository.js";

export type AppOptions = {
  frontendOrigin: string;
  checkDatabase: () => Promise<void>;
  authRepository?: AuthRepository;
  accountRepository?: AccountRepository;
  transactionRepository?: TransactionRepository;
  dashboardRepository?: DashboardRepository;
  sessionTtlSeconds?: number;
  secureCookies?: boolean;
  logLevel?: LogLevel;
  loggerEnabled?: boolean;
};

const healthResponse = {
  type: "object",
  properties: { status: { type: "string", const: "ok" } },
  required: ["status"],
  additionalProperties: false,
} as const;

const readinessResponse = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ready", "not_ready"] },
    database: { type: "string", enum: ["ok", "unavailable"] },
  },
  required: ["status", "database"],
  additionalProperties: false,
} as const;

export function buildApp(options: AppOptions): FastifyInstance {
  const app = Fastify({
    logger: options.loggerEnabled === false ? false : { level: options.logLevel ?? "info" },
    genReqId: () => randomUUID(),
    ajv: {
      customOptions: {
        allErrors: true,
        coerceTypes: false,
        useDefaults: false,
        removeAdditional: false,
      },
    },
  });

  void app.register(cors, {
    origin: (origin, callback) => {
      if (origin === options.frontendOrigin) {
        callback(null, origin);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "X-CSRF-Token", "Idempotency-Key"],
  });

  void app.register(rateLimit, {
    global: false,
    errorResponseBuilder: () => ({ statusCode: 429 }),
  });

  if (options.authRepository) {
    app.decorateRequest("authenticatedUser", null);
    void app.register(registerAuthRoutes, {
      repository: options.authRepository,
      frontendOrigin: options.frontendOrigin,
      sessionTtlSeconds: options.sessionTtlSeconds ?? 7 * 24 * 60 * 60,
      secureCookies: options.secureCookies ?? false,
      prefix: "/api/v1/auth",
    });
  }

  if (options.authRepository && options.accountRepository) {
    void app.register(registerAccountRoutes, {
      authRepository: options.authRepository,
      frontendOrigin: options.frontendOrigin,
      repository: options.accountRepository,
      prefix: "/api/v1",
    });
  }

  if (options.authRepository && options.transactionRepository) {
    void app.register(registerTransactionRoutes, {
      authRepository: options.authRepository,
      frontendOrigin: options.frontendOrigin,
      repository: options.transactionRepository,
      prefix: "/api/v1",
    });
  }

  if (options.authRepository && options.dashboardRepository) {
    void app.register(registerDashboardRoutes, {
      authRepository: options.authRepository,
      repository: options.dashboardRepository,
      prefix: "/api/v1",
    });
  }

  app.get(
    "/health",
    { schema: { response: { 200: healthResponse } } },
    async () => ({ status: "ok" }),
  );

  app.get(
    "/ready",
    {
      schema: {
        response: {
          200: readinessResponse,
          503: readinessResponse,
        },
      },
    },
    async (request, reply) => {
      try {
        await options.checkDatabase();
        return reply.code(200).send({ status: "ready", database: "ok" });
      } catch {
        request.log.warn({ requestId: request.id }, "Database readiness check failed.");
        return reply.code(503).send({ status: "not_ready", database: "unavailable" });
      }
    },
  );

  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({
      error: {
        code: "NOT_FOUND",
        message: "The requested resource was not found.",
        requestId: request.id,
      },
    }),
  );

  app.setErrorHandler((error, request, reply) => {
    if (
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      error.statusCode === 429
    ) {
      return reply.code(429).send({
        error: {
          code: "RATE_LIMITED",
          message: "Too many authentication attempts. Try again later.",
          requestId: request.id,
        },
      });
    }

    if (
      typeof error === "object" &&
      error !== null &&
      (("validation" in error) || ("code" in error && error.code === "FST_ERR_CTP_EMPTY_JSON_BODY"))
    ) {
      return reply.code(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "The request is invalid.",
          requestId: request.id,
        },
      });
    }
    request.log.error(
      { requestId: request.id, errorType: error instanceof Error ? error.name : "unknown" },
      "Unhandled backend request error.",
    );
    return reply.code(500).send({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
        requestId: request.id,
      },
    });
  });

  return app;
}
