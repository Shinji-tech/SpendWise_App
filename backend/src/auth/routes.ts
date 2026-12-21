import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { hashPassword, verifyPassword } from "./password.js";
import {
  hashSessionToken,
  type AuthRepository,
  type SafeUser,
} from "./repository.js";

declare module "fastify" {
  interface FastifyRequest {
    authenticatedUser: SafeUser | null;
  }
}

type AuthRoutesOptions = {
  repository: AuthRepository;
  frontendOrigin: string;
  sessionTtlSeconds: number;
  secureCookies: boolean;
};

type RegisterBody = {
  name: string;
  email: string;
  password: string;
};

type LoginBody = {
  email: string;
  password: string;
};

const COOKIE_NAME = "spendwise_session";
const COOKIE_PATH = "/api/v1";
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
let dummyHash: Promise<string> | undefined;

const safeUserSchema = {
  type: "object",
  properties: {
    id: { type: "string", format: "uuid" },
    name: { type: "string" },
    email: { type: "string", format: "email" },
    defaultCurrency: { type: "string", const: "VND" },
    timezone: { type: "string" },
    createdAt: { type: "string", format: "date-time" },
  },
  required: ["id", "name", "email", "defaultCurrency", "timezone", "createdAt"],
  additionalProperties: false,
} as const;

const userSuccessSchema = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: { user: safeUserSchema },
      required: ["user"],
      additionalProperties: false,
    },
  },
  required: ["data"],
  additionalProperties: false,
} as const;

const registrationSuccessSchema = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: { message: { type: "string", const: "Registration request processed." } },
      required: ["message"],
      additionalProperties: false,
    },
  },
  required: ["data"],
  additionalProperties: false,
} as const;

const logoutSuccessSchema = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: { success: { type: "boolean", const: true } },
      required: ["success"],
      additionalProperties: false,
    },
  },
  required: ["data"],
  additionalProperties: false,
} as const;

const errorSchema = {
  type: "object",
  properties: {
    error: {
      type: "object",
      properties: {
        code: { type: "string" },
        message: { type: "string" },
        requestId: { type: "string" },
      },
      required: ["code", "message", "requestId"],
      additionalProperties: false,
    },
  },
  required: ["error"],
  additionalProperties: false,
} as const;

const registerBodySchema = {
  type: "object",
  properties: {
    name: {
      type: "string",
      minLength: 2,
      maxLength: 100,
      pattern: "^\\s*\\S.{0,98}\\S\\s*$",
    },
    email: { type: "string", format: "email", maxLength: 254 },
    password: { type: "string", minLength: 12, maxLength: 128, pattern: "\\S" },
  },
  required: ["name", "email", "password"],
  additionalProperties: false,
} as const;

const loginBodySchema = {
  type: "object",
  properties: {
    email: { type: "string", format: "email", maxLength: 254 },
    password: { type: "string", minLength: 1, maxLength: 128 },
  },
  required: ["email", "password"],
  additionalProperties: false,
} as const;

function sendError(
  reply: FastifyReply,
  request: FastifyRequest,
  statusCode: number,
  code: string,
  message: string,
) {
  return reply.code(statusCode).send({
    error: { code, message, requestId: request.id },
  });
}

function readSessionToken(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const cookie = part.trim();
    if (!cookie.startsWith(`${COOKIE_NAME}=`)) continue;
    const token = cookie.slice(COOKIE_NAME.length + 1);
    return SESSION_TOKEN_PATTERN.test(token) ? token : null;
  }
  return null;
}

function setSessionCookie(
  reply: FastifyReply,
  token: string,
  expiresAt: Date,
  secure: boolean,
) {
  const parts = [
    `${COOKIE_NAME}=${token}`,
    `Path=${COOKIE_PATH}`,
    "HttpOnly",
    `SameSite=${secure ? "None" : "Lax"}`,
    `Max-Age=${Math.floor((expiresAt.getTime() - Date.now()) / 1000)}`,
    `Expires=${expiresAt.toUTCString()}`,
  ];
  if (secure) parts.push("Secure");
  reply.header("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(reply: FastifyReply, secure: boolean) {
  const parts = [
    `${COOKIE_NAME}=`,
    `Path=${COOKIE_PATH}`,
    "HttpOnly",
    `SameSite=${secure ? "None" : "Lax"}`,
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ];
  if (secure) parts.push("Secure");
  reply.header("Set-Cookie", parts.join("; "));
}

function requireFrontendOrigin(frontendOrigin: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.headers.origin !== frontendOrigin) {
      return sendError(
        reply,
        request,
        403,
        "CSRF_FORBIDDEN",
        "The request origin is not allowed.",
      );
    }
  };
}

export function requireAuthentication(repository: AuthRepository) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const token = readSessionToken(request.headers.cookie);
    if (!token) {
      return sendError(
        reply,
        request,
        401,
        "UNAUTHENTICATED",
        "Authentication is required.",
      );
    }

    const session = await repository.findActiveSession(hashSessionToken(token));
    if (!session) {
      return sendError(
        reply,
        request,
        401,
        "UNAUTHENTICATED",
        "Authentication is required.",
      );
    }
    request.authenticatedUser = session.user;
  };
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  options: AuthRoutesOptions,
): Promise<void> {
  const originCheck = requireFrontendOrigin(options.frontendOrigin);
  app.decorateRequest("authenticatedUser", null);

  app.post<{ Body: RegisterBody }>(
    "/register",
    {
      config: { rateLimit: { max: 10, timeWindow: 60_000 } },
      preValidation: async (request) => {
        if (request.body) request.body.email = request.body.email.trim().toLowerCase();
      },
      preHandler: originCheck,
      schema: {
        body: registerBodySchema,
        response: {
          200: registrationSuccessSchema,
          400: errorSchema,
          403: errorSchema,
          429: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const name = request.body.name.trim();
      const email = request.body.email.trim().toLowerCase();
      const passwordHash = await hashPassword(request.body.password);
      await options.repository.createUser({
        id: randomUUID(),
        name,
        email,
        passwordHash,
      });
      return reply.code(200).send({
        data: { message: "Registration request processed." },
      });
    },
  );

  app.post<{ Body: LoginBody }>(
    "/login",
    {
      config: { rateLimit: { max: 10, timeWindow: 60_000 } },
      preValidation: async (request) => {
        if (request.body) request.body.email = request.body.email.trim().toLowerCase();
      },
      preHandler: originCheck,
      schema: {
        body: loginBodySchema,
        response: {
          200: userSuccessSchema,
          400: errorSchema,
          401: errorSchema,
          403: errorSchema,
          429: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const email = request.body.email.trim().toLowerCase();
      const user = await options.repository.findUserByEmail(email);
      if (!user && !dummyHash) {
        dummyHash = hashPassword(randomBytes(32).toString("hex"));
      }
      const passwordMatches = await verifyPassword(
        request.body.password,
        user ? user.passwordHash : await dummyHash!,
      );
      if (!user || !user.isActive || !passwordMatches) {
        return sendError(
          reply,
          request,
          401,
          "INVALID_CREDENTIALS",
          "Email or password is incorrect.",
        );
      }

      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + options.sessionTtlSeconds * 1000);
      await options.repository.createSession({
        id: randomUUID(),
        userId: user.id,
        tokenHash: hashSessionToken(token),
        expiresAt,
      });
      setSessionCookie(reply, token, expiresAt, options.secureCookies);
      return reply.code(200).send({
        data: {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            defaultCurrency: user.defaultCurrency,
            timezone: user.timezone,
            createdAt: user.createdAt,
          },
        },
      });
    },
  );

  app.get(
    "/me",
    {
      preHandler: requireAuthentication(options.repository),
      schema: {
        response: { 200: userSuccessSchema, 401: errorSchema },
      },
    },
    async (request) => ({ data: { user: request.authenticatedUser! } }),
  );

  app.post(
    "/logout",
    {
      preHandler: originCheck,
      schema: {
        response: { 200: logoutSuccessSchema, 403: errorSchema },
      },
    },
    async (request, reply) => {
      const token = readSessionToken(request.headers.cookie);
      if (token) await options.repository.revokeSession(hashSessionToken(token));
      clearSessionCookie(reply, options.secureCookies);
      return reply.code(200).send({ data: { success: true } });
    },
  );
}
