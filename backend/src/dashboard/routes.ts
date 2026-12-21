import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAuthentication } from "../auth/routes.js";
import type { AuthRepository } from "../auth/repository.js";
import { isCalendarDate } from "../utils/date.js";
import type { DashboardRepository } from "./repository.js";

type DashboardRoutesOptions = {
  authRepository: AuthRepository;
  repository: DashboardRepository;
};

type DashboardQuery = {
  from?: string;
  to?: string;
};

type CalendarRange = {
  from: string;
  to: string;
};

const datePattern = "^[0-9]{4}-[0-9]{2}-[0-9]{2}$";

const amountStringSchema = {
  type: "string",
  pattern: "^(0|[1-9][0-9]*)$",
} as const;

const signedAmountStringSchema = {
  type: "string",
  pattern: "^(0|-?[1-9][0-9]*)$",
} as const;

const dashboardTransactionSchema = {
  type: "object",
  properties: {
    id: { type: "string", format: "uuid" },
    accountId: { type: "string", format: "uuid" },
    accountName: { type: "string" },
    categoryId: { type: "string" },
    categoryName: { type: "string" },
    type: { type: "string", enum: ["income", "expense"] },
    title: { type: "string" },
    note: { type: "string" },
    amountMinor: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    currency: { type: "string", const: "VND" },
    transactionDate: { type: "string", format: "date" },
    status: { type: "string", enum: ["confirmed", "needs_review", "processing"] },
    createdAt: { type: "string", format: "date-time" },
  },
  required: [
    "id",
    "accountId",
    "accountName",
    "categoryId",
    "categoryName",
    "type",
    "title",
    "note",
    "amountMinor",
    "currency",
    "transactionDate",
    "status",
    "createdAt",
  ],
  additionalProperties: false,
} as const;

const summaryResponseSchema = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: {
        range: {
          type: "object",
          properties: {
            from: { type: "string", format: "date" },
            to: { type: "string", format: "date" },
            timezone: { type: "string" },
          },
          required: ["from", "to", "timezone"],
          additionalProperties: false,
        },
        currency: { type: "string", const: "VND" },
        overview: {
          type: "object",
          properties: {
            incomeMinor: amountStringSchema,
            expenseMinor: amountStringSchema,
            netMinor: signedAmountStringSchema,
          },
          required: ["incomeMinor", "expenseMinor", "netMinor"],
          additionalProperties: false,
        },
        accountBalanceMinor: signedAmountStringSchema,
        trends: {
          type: "array",
          items: {
            type: "object",
            properties: {
              date: { type: "string", format: "date" },
              incomeMinor: amountStringSchema,
              expenseMinor: amountStringSchema,
            },
            required: ["date", "incomeMinor", "expenseMinor"],
            additionalProperties: false,
          },
        },
        expenseCategories: {
          type: "array",
          items: {
            type: "object",
            properties: {
              categoryId: { type: "string" },
              name: { type: "string" },
              amountMinor: amountStringSchema,
            },
            required: ["categoryId", "name", "amountMinor"],
            additionalProperties: false,
          },
        },
        recentTransactions: {
          type: "array",
          items: dashboardTransactionSchema,
        },
      },
      required: [
        "range",
        "currency",
        "overview",
        "accountBalanceMinor",
        "trends",
        "expenseCategories",
        "recentTransactions",
      ],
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

const querySchema = {
  type: "object",
  properties: {
    from: { type: "string", format: "date", pattern: datePattern },
    to: { type: "string", format: "date", pattern: datePattern },
  },
  additionalProperties: false,
} as const;

function getLocalDateParts(timeZone: string, now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.get("year")),
    month: Number(values.get("month")),
    day: Number(values.get("day")),
  };
}

export function getCurrentMonthRange(
  timeZone: string,
  now = new Date(),
): CalendarRange {
  const { year, month } = getLocalDateParts(timeZone, now);
  const monthText = String(month).padStart(2, "0");
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    from: `${String(year).padStart(4, "0")}-${monthText}-01`,
    to: `${String(year).padStart(4, "0")}-${monthText}-${String(lastDay).padStart(2, "0")}`,
  };
}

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

export async function registerDashboardRoutes(
  app: FastifyInstance,
  options: DashboardRoutesOptions,
): Promise<void> {
  app.get<{ Querystring: DashboardQuery }>(
    "/dashboard/summary",
    {
      preHandler: requireAuthentication(options.authRepository),
      schema: {
        querystring: querySchema,
        response: {
          200: summaryResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = request.authenticatedUser!;
      const currentMonth = getCurrentMonthRange(user.timezone);
      const from = request.query.from ?? currentMonth.from;
      const to = request.query.to ?? currentMonth.to;

      if (!isCalendarDate(from) || !isCalendarDate(to)) {
        return sendError(reply, request, 400, "INVALID_DATE", "A date is invalid.");
      }
      if (from > to) {
        return sendError(
          reply,
          request,
          400,
          "INVALID_DATE_RANGE",
          "The from date must not be after the to date.",
        );
      }

      const summary = await options.repository.getSummary(user.id, from, to);
      return {
        data: {
          range: { from, to, timezone: user.timezone },
          ...summary,
        },
      };
    },
  );
}
