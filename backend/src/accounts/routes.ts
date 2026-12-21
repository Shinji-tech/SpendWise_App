import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAuthentication, requireFrontendOrigin } from "../auth/routes.js";
import type { AuthRepository } from "../auth/repository.js";
import type { AccountRepository, AccountType } from "./repository.js";

type AccountRoutesOptions = {
  authRepository: AuthRepository;
  frontendOrigin: string;
  repository: AccountRepository;
};

type AccountParams = { id: string };
type CreateAccountBody = {
  name: string;
  type: AccountType;
  openingBalanceMinor?: number;
};
type UpdateAccountBody = Partial<CreateAccountBody>;

const accountSchema = {
  type: "object",
  properties: {
    id: { type: "string", format: "uuid" },
    name: { type: "string", minLength: 1, maxLength: 80 },
    type: { type: "string", enum: ["cash", "wallet", "bank"] },
    currency: { type: "string", const: "VND" },
    openingBalanceMinor: {
      type: "integer",
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
    },
    archivedAt: {
      anyOf: [{ type: "string", format: "date-time" }, { type: "null" }],
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
  required: [
    "id",
    "name",
    "type",
    "currency",
    "openingBalanceMinor",
    "archivedAt",
    "createdAt",
    "updatedAt",
  ],
  additionalProperties: false,
} as const;

const listResponseSchema = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: { accounts: { type: "array", items: accountSchema } },
      required: ["accounts"],
      additionalProperties: false,
    },
  },
  required: ["data"],
  additionalProperties: false,
} as const;

const accountResponseSchema = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: { account: accountSchema },
      required: ["account"],
      additionalProperties: false,
    },
  },
  required: ["data"],
  additionalProperties: false,
} as const;

const errorResponseSchema = {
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

const accountParamsSchema = {
  type: "object",
  properties: { id: { type: "string", format: "uuid" } },
  required: ["id"],
  additionalProperties: false,
} as const;

const createAccountBodySchema = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1, maxLength: 80, pattern: "\\S" },
    type: { type: "string", enum: ["cash", "wallet", "bank"] },
    openingBalanceMinor: {
      type: "integer",
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
    },
  },
  required: ["name", "type"],
  additionalProperties: false,
} as const;

const updateAccountBodySchema = {
  ...createAccountBodySchema,
  required: [],
  minProperties: 1,
} as const;

function sendAccountError(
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

export async function registerAccountRoutes(
  app: FastifyInstance,
  options: AccountRoutesOptions,
): Promise<void> {
  const authenticate = requireAuthentication(options.authRepository);
  const originCheck = requireFrontendOrigin(options.frontendOrigin);

  app.get(
    "/accounts",
    {
      preHandler: authenticate,
      schema: {
        response: { 200: listResponseSchema, 401: errorResponseSchema },
      },
    },
    async (request) => ({
      data: {
        accounts: await options.repository.listActive(request.authenticatedUser!.id),
      },
    }),
  );

  app.get<{ Params: AccountParams }>(
    "/accounts/:id",
    {
      preHandler: authenticate,
      schema: {
        params: accountParamsSchema,
        response: {
          200: accountResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const account = await options.repository.findById(
        request.authenticatedUser!.id,
        request.params.id,
      );
      if (!account) {
        return sendAccountError(reply, request, 404, "ACCOUNT_NOT_FOUND", "Account not found.");
      }
      return { data: { account } };
    },
  );

  app.post<{ Body: CreateAccountBody }>(
    "/accounts",
    {
      preHandler: [authenticate, originCheck],
      schema: {
        body: createAccountBodySchema,
        response: {
          201: accountResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const account = await options.repository.create({
        id: randomUUID(),
        userId: request.authenticatedUser!.id,
        name: request.body.name.trim(),
        type: request.body.type,
        openingBalanceMinor: request.body.openingBalanceMinor ?? 0,
      });
      return reply.code(201).send({ data: { account } });
    },
  );

  app.patch<{ Params: AccountParams; Body: UpdateAccountBody }>(
    "/accounts/:id",
    {
      preHandler: [authenticate, originCheck],
      schema: {
        params: accountParamsSchema,
        body: updateAccountBodySchema,
        response: {
          200: accountResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const input: UpdateAccountBody = {};
      if (request.body.name !== undefined) input.name = request.body.name.trim();
      if (request.body.type !== undefined) input.type = request.body.type;
      if (request.body.openingBalanceMinor !== undefined) {
        input.openingBalanceMinor = request.body.openingBalanceMinor;
      }
      const account = await options.repository.update(
        request.authenticatedUser!.id,
        request.params.id,
        input,
      );
      if (!account) {
        return sendAccountError(reply, request, 404, "ACCOUNT_NOT_FOUND", "Account not found.");
      }
      return { data: { account } };
    },
  );

  app.delete<{ Params: AccountParams }>(
    "/accounts/:id",
    {
      preHandler: [authenticate, originCheck],
      schema: {
        params: accountParamsSchema,
        response: {
          200: accountResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const account = await options.repository.archive(
        request.authenticatedUser!.id,
        request.params.id,
      );
      if (!account) {
        return sendAccountError(reply, request, 404, "ACCOUNT_NOT_FOUND", "Account not found.");
      }
      return reply.code(200).send({ data: { account } });
    },
  );
}
