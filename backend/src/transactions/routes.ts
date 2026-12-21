import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAuthentication, requireFrontendOrigin } from "../auth/routes.js";
import type { AuthRepository } from "../auth/repository.js";
import {
  InvalidAccountReferenceError,
  InvalidCategoryReferenceError,
  type TransactionRepository,
  type TransactionType,
} from "./repository.js";

type TransactionRoutesOptions = {
  authRepository: AuthRepository;
  frontendOrigin: string;
  repository: TransactionRepository;
};

type TransactionParams = { id: string };
type TransactionQuery = {
  page?: string;
  limit?: string;
  type?: TransactionType;
  accountId?: string;
  categoryId?: string;
  from?: string;
  to?: string;
};
type TransactionBody = {
  accountId: string;
  categoryId: string;
  type: TransactionType;
  title: string;
  note?: string;
  amountMinor: number;
  transactionDate: string;
};
type UpdateTransactionBody = Partial<TransactionBody>;

const MAX_PAGE = 1_000_000;
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const transactionSchema = {
  type: "object",
  properties: {
    id: { type: "string", format: "uuid" },
    accountId: { type: "string", format: "uuid" },
    categoryId: { type: "string" },
    type: { type: "string", enum: ["income", "expense"] },
    title: { type: "string", minLength: 2, maxLength: 120 },
    note: { type: "string" },
    amountMinor: {
      type: "integer",
      minimum: 1,
      maximum: Number.MAX_SAFE_INTEGER,
    },
    currency: { type: "string", const: "VND" },
    transactionDate: { type: "string", format: "date" },
    status: { type: "string", enum: ["confirmed", "needs_review", "processing"] },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
  required: [
    "id",
    "accountId",
    "categoryId",
    "type",
    "title",
    "note",
    "amountMinor",
    "currency",
    "transactionDate",
    "status",
    "createdAt",
    "updatedAt",
  ],
  additionalProperties: false,
} as const;

const transactionResponseSchema = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: { transaction: transactionSchema },
      required: ["transaction"],
      additionalProperties: false,
    },
  },
  required: ["data"],
  additionalProperties: false,
} as const;

const listResponseSchema = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: {
        transactions: { type: "array", items: transactionSchema },
        pagination: {
          type: "object",
          properties: {
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
          },
          required: ["page", "limit", "total", "totalPages"],
          additionalProperties: false,
        },
      },
      required: ["transactions", "pagination"],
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

const transactionParamsSchema = {
  type: "object",
  properties: { id: { type: "string", format: "uuid" } },
  required: ["id"],
  additionalProperties: false,
} as const;

const transactionQuerySchema = {
  type: "object",
  properties: {
    page: { type: "string", pattern: "^[1-9][0-9]{0,6}$" },
    limit: { type: "string", pattern: "^[1-9][0-9]{0,2}$" },
    type: { type: "string", enum: ["income", "expense"] },
    accountId: { type: "string", format: "uuid" },
    categoryId: { type: "string", minLength: 1, maxLength: 80, pattern: "\\S" },
    from: { type: "string", format: "date" },
    to: { type: "string", format: "date" },
  },
  additionalProperties: false,
} as const;

const transactionBodySchema = {
  type: "object",
  properties: {
    accountId: { type: "string", format: "uuid" },
    categoryId: { type: "string", minLength: 1, maxLength: 80, pattern: "\\S" },
    type: { type: "string", enum: ["income", "expense"] },
    title: {
      type: "string",
      minLength: 2,
      maxLength: 120,
      pattern: "^\\s*\\S.{0,118}\\S\\s*$",
    },
    note: { type: "string", maxLength: 4000 },
    amountMinor: {
      type: "integer",
      minimum: 1,
      maximum: Number.MAX_SAFE_INTEGER,
    },
    transactionDate: {
      type: "string",
      format: "date",
      pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
    },
  },
  required: ["accountId", "categoryId", "type", "title", "amountMinor", "transactionDate"],
  additionalProperties: false,
} as const;

const updateTransactionBodySchema = {
  ...transactionBodySchema,
  required: [],
  minProperties: 1,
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

function isValidDate(value: string): boolean {
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day >= 1 && day <= daysInMonth[month - 1]!;
}

function toPositiveInteger(value: string | undefined, fallback: number): number {
  return value === undefined ? fallback : Number(value);
}

function referenceError(
  error: unknown,
  reply: FastifyReply,
  request: FastifyRequest,
) {
  if (error instanceof InvalidAccountReferenceError) {
    return sendError(reply, request, 400, "INVALID_ACCOUNT", "The account is invalid or inactive.");
  }
  if (error instanceof InvalidCategoryReferenceError) {
    return sendError(
      reply,
      request,
      400,
      "INVALID_CATEGORY",
      "The category is invalid, inactive, or incompatible with the transaction type.",
    );
  }
  throw error;
}

export async function registerTransactionRoutes(
  app: FastifyInstance,
  options: TransactionRoutesOptions,
): Promise<void> {
  const authenticate = requireAuthentication(options.authRepository);
  const originCheck = requireFrontendOrigin(options.frontendOrigin);

  app.get<{ Querystring: TransactionQuery }>(
    "/transactions",
    {
      preHandler: authenticate,
      schema: {
        querystring: transactionQuerySchema,
        response: { 200: listResponseSchema, 400: errorResponseSchema, 401: errorResponseSchema },
      },
    },
    async (request, reply) => {
      const page = toPositiveInteger(request.query.page, DEFAULT_PAGE);
      const limit = toPositiveInteger(request.query.limit, DEFAULT_LIMIT);
      if (!Number.isSafeInteger(page) || page > MAX_PAGE || limit > MAX_LIMIT) {
        return sendError(
          reply,
          request,
          400,
          "INVALID_REQUEST",
          "The pagination parameters are outside the supported range.",
        );
      }
      if (
        (request.query.from && !isValidDate(request.query.from)) ||
        (request.query.to && !isValidDate(request.query.to))
      ) {
        return sendError(reply, request, 400, "INVALID_DATE", "A date filter is invalid.");
      }
      if (request.query.from && request.query.to && request.query.from > request.query.to) {
        return sendError(
          reply,
          request,
          400,
          "INVALID_DATE_RANGE",
          "The from date must not be after the to date.",
        );
      }

      const result = await options.repository.list(request.authenticatedUser!.id, {
        ...request.query,
        page,
        limit,
      });
      return {
        data: {
          transactions: result.transactions,
          pagination: {
            page: result.page,
            limit: result.limit,
            total: result.total,
            totalPages: result.totalPages,
          },
        },
      };
    },
  );

  app.get<{ Params: TransactionParams }>(
    "/transactions/:id",
    {
      preHandler: authenticate,
      schema: {
        params: transactionParamsSchema,
        response: {
          200: transactionResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const transaction = await options.repository.findById(
        request.authenticatedUser!.id,
        request.params.id,
      );
      if (!transaction) {
        return sendError(
          reply,
          request,
          404,
          "TRANSACTION_NOT_FOUND",
          "Transaction not found.",
        );
      }
      return { data: { transaction } };
    },
  );

  app.post<{ Body: TransactionBody }>(
    "/transactions",
    {
      preHandler: [authenticate, originCheck],
      schema: {
        body: transactionBodySchema,
        response: {
          201: transactionResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      if (!isValidDate(request.body.transactionDate)) {
        return sendError(reply, request, 400, "INVALID_DATE", "The transaction date is invalid.");
      }
      try {
        const transaction = await options.repository.create(request.authenticatedUser!.id, {
          id: randomUUID(),
          accountId: request.body.accountId,
          categoryId: request.body.categoryId,
          type: request.body.type,
          title: request.body.title.trim(),
          note: request.body.note ?? "",
          amountMinor: request.body.amountMinor,
          transactionDate: request.body.transactionDate,
        });
        return reply.code(201).send({ data: { transaction } });
      } catch (error) {
        return referenceError(error, reply, request);
      }
    },
  );

  app.patch<{ Params: TransactionParams; Body: UpdateTransactionBody }>(
    "/transactions/:id",
    {
      preHandler: [authenticate, originCheck],
      schema: {
        params: transactionParamsSchema,
        body: updateTransactionBodySchema,
        response: {
          200: transactionResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      if (
        request.body.transactionDate !== undefined &&
        !isValidDate(request.body.transactionDate)
      ) {
        return sendError(reply, request, 400, "INVALID_DATE", "The transaction date is invalid.");
      }
      try {
        const transaction = await options.repository.update(
          request.authenticatedUser!.id,
          request.params.id,
          {
            ...request.body,
            ...(request.body.title !== undefined
              ? { title: request.body.title.trim() }
              : {}),
          },
        );
        if (!transaction) {
          return sendError(
            reply,
            request,
            404,
            "TRANSACTION_NOT_FOUND",
            "Transaction not found.",
          );
        }
        return { data: { transaction } };
      } catch (error) {
        return referenceError(error, reply, request);
      }
    },
  );

  app.delete<{ Params: TransactionParams }>(
    "/transactions/:id",
    {
      preHandler: [authenticate, originCheck],
      schema: {
        params: transactionParamsSchema,
        response: {
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const deleted = await options.repository.delete(
        request.authenticatedUser!.id,
        request.params.id,
      );
      if (!deleted) {
        return sendError(
          reply,
          request,
          404,
          "TRANSACTION_NOT_FOUND",
          "Transaction not found.",
        );
      }
      return reply.code(204).send();
    },
  );
}
