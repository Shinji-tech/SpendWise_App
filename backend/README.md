# SpendWise backend

This is the independent Fastify API. It uses PostgreSQL and does not run inside the Next.js application.

## Local setup

```powershell
cd .\backend
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# Set DATABASE_URL and FRONTEND_ORIGIN in .env before continuing.
npm run db:migrate
npm run db:seed
npm run dev
```

The API listens on `http://127.0.0.1:4000` by default. For local browser development, use `http://localhost` consistently for both frontend and API URLs (for example, `http://localhost:3000` and `http://localhost:4000`).

Required configuration:

- `DATABASE_URL`: PostgreSQL connection URL.
- `FRONTEND_ORIGIN`: one exact HTTP(S) origin, without a path. It controls credentialed CORS and the Origin check on state-changing authentication and account requests.
- `SESSION_TTL_DAYS`: optional integer from 1 to 30; defaults to 7.
- `NODE_ENV`: set to `production` in production to enable `Secure` cookies.
- `HOST`, `PORT`, and `LOG_LEVEL` are optional; defaults are `127.0.0.1`, `4000`, and `info`.

## Browser authentication and deployment

The API sets an HttpOnly session cookie. Browser requests to the API must include credentials (for example, `fetch(apiUrl, { credentials: "include", ... })`). The browser sends the configured frontend `Origin` automatically; registration, login, logout, and account mutations reject missing or non-matching origins.

In production, serve the API over HTTPS and set `NODE_ENV=production`. The cookie uses `Secure; SameSite=None` so a separately hosted frontend can send it on credentialed cross-origin requests. CORS still allows only `FRONTEND_ORIGIN`, and the exact-Origin check protects state-changing authentication requests against CSRF. Set `FRONTEND_ORIGIN` to the frontend's exact scheme, hostname, and port, with no trailing slash or path.

Browsers may block third-party cookies when the frontend and API are on different sites, regardless of `SameSite=None`. Prefer same-site frontend/API deployment where possible and verify the target browsers' cookie policies. Never disable `Secure` in production.

Locally, cookies use `SameSite=Lax` and omit `Secure` so they work over HTTP. Use `localhost` consistently instead of mixing `localhost` and `127.0.0.1` in browser URLs.

Registration returns the same generic response for new and already-registered addresses to avoid account enumeration. Clients should not expect a profile in the registration response; use login followed by `/api/v1/auth/me` to retrieve it.

## Accounts API

All account routes require a valid session cookie. Account mutations also require the exact configured `Origin`.

| Method | Path | Behavior |
|---|---|---|
| `GET` | `/api/v1/accounts` | List this user's active (non-archived) accounts; an empty list is valid. |
| `GET` | `/api/v1/accounts/:id` | Get an owned account by UUID. Archived accounts remain retrievable by ID. |
| `POST` | `/api/v1/accounts` | Create an account. |
| `PATCH` | `/api/v1/accounts/:id` | Update name, type, and/or opening balance on an active owned account. |
| `DELETE` | `/api/v1/accounts/:id` | Archive an owned account; this operation is idempotent. |

Supported `type` values are `cash`, `wallet`, and `bank`, matching the applied database constraint. The reference frontend's `cash`, `momo`, and `vietcombank` values are mock account identifiers, not persisted account types. Account IDs are UUIDs. The API always stores `currency: "VND"` and accepts `openingBalanceMinor` as a non-negative safe integer; omitted opening balances default to zero. `userId`, currency, and archive state cannot be supplied or changed by clients.

Example create request:

```json
{
  "name": "Daily cash",
  "type": "cash",
  "openingBalanceMinor": 250000
}
```

Successful create, read, and update responses use `{ "data": { "account": { ... } } }`; list responses use `{ "data": { "accounts": [...] } }`. Account objects contain `id`, `name`, `type`, `currency`, `openingBalanceMinor`, `archivedAt`, `createdAt`, and `updatedAt`, but never `userId`.

DELETE archives rather than physically deleting, whether or not transactions currently exist. The applied schema stores `archived_at`; transactions reference accounts without a cascading delete. Archiving preserves transaction history, removes the account from the active list, and leaves it retrievable by its owner. Archived accounts cannot be patched.

## Transactions API

All transaction routes require a valid session cookie. `POST`, `PATCH`, and `DELETE` also require the exact configured `Origin`.

| Method | Path | Behavior |
|---|---|---|
| `GET` | `/api/v1/transactions` | List this user's active transactions. |
| `GET` | `/api/v1/transactions/:id` | Get an active owned transaction by UUID. |
| `POST` | `/api/v1/transactions` | Create a transaction. |
| `PATCH` | `/api/v1/transactions/:id` | Update supported fields on an active owned transaction. |
| `DELETE` | `/api/v1/transactions/:id` | Soft-delete an owned transaction. |

List query parameters are `page` (default `1`), `limit` (default `20`, maximum `100`), `type` (`income` or `expense`), `accountId` (UUID), `categoryId`, and inclusive `from`/`to` dates (`YYYY-MM-DD`). Results are stably ordered by transaction date, creation time, then ID, all descending. The response includes `{ "data": { "transactions": [...], "pagination": { "page": 1, "limit": 20, "total": 0, "totalPages": 0 } } }`.

Create and update accept `accountId`, `categoryId`, `type`, `title`, `note`, `amountMinor`, and `transactionDate`. Create requires all except `note`; update accepts one or more of these fields. `title` is the transaction description stored in the schema's `title` column. Amounts must be positive safe integers in VND; dates must be valid calendar dates. Accounts must belong to the session user and be active. Categories must be active and compatible with the income/expense type. Currency is always VND; ownership, status, receipt references, and idempotency keys are not client-writable.

Example request and response:

```http
POST /api/v1/transactions
Origin: http://localhost:3000
Cookie: spendwise_session=<session-token>
Content-Type: application/json
```

```json
{
  "accountId": "8cb221e4-7024-41c4-a8e3-dc30ff99f4c2",
  "categoryId": "food",
  "type": "expense",
  "title": "Lunch",
  "note": "Team meal",
  "amountMinor": 125000,
  "transactionDate": "2025-03-20"
}
```

```json
{
  "data": {
    "transaction": {
      "id": "09bc5670-ff91-4bc8-99d1-1b9f3857768a",
      "accountId": "8cb221e4-7024-41c4-a8e3-dc30ff99f4c2",
      "categoryId": "food",
      "type": "expense",
      "title": "Lunch",
      "note": "Team meal",
      "amountMinor": 125000,
      "currency": "VND",
      "transactionDate": "2025-03-20",
      "status": "confirmed",
      "createdAt": "2025-03-20T12:00:00.000Z",
      "updatedAt": "2025-03-20T12:00:00.000Z"
    }
  }
}
```

DELETE sets `deleted_at` and returns `204 No Content`; repeating DELETE for the same owned transaction also returns 204. Deleted rows remain stored for history but are excluded from lists and return 404 from GET/PATCH. Missing and non-owned transaction IDs both return 404. Errors use the common `{ "error": { "code": "...", "message": "...", "requestId": "..." } }` response; invalid request/reference data returns 400.

## Dashboard summary

`GET /api/v1/dashboard/summary` requires an authenticated session cookie. It accepts optional `from` and `to` query parameters in `YYYY-MM-DD` format. Each omitted boundary defaults to the current calendar month's first or last day in the authenticated user's timezone; if both are omitted, the full current month is selected. Invalid dates and reversed ranges return 400.

The date range applies to the overview, daily trends, expense categories, and recent transactions. `accountBalanceMinor` is an all-time balance across active (non-archived) accounts: opening balance plus confirmed income minus confirmed expenses. Archived accounts are excluded from this balance, but their transactions remain part of historical date-range totals and lists. Only `confirmed` transactions affect totals, trends, category breakdowns, and account balances; `needs_review` and `processing` transactions are excluded from those calculations. Recent transactions include every status, include the status field, exclude soft-deleted rows, and are limited to the ten most recent in the selected range.

Aggregated minor-unit amounts are decimal integer strings to preserve exact PostgreSQL sums without floating-point rounding. Recent transaction `amountMinor` values remain safe integers, matching the transactions API.

Example:

```http
GET /api/v1/dashboard/summary?from=2025-03-01&to=2025-03-31
Cookie: spendwise_session=<session-token>
```

```json
{
  "data": {
    "range": {
      "from": "2025-03-01",
      "to": "2025-03-31",
      "timezone": "Asia/Ho_Chi_Minh"
    },
    "currency": "VND",
    "overview": {
      "incomeMinor": "2000000",
      "expenseMinor": "700000",
      "netMinor": "1300000"
    },
    "accountBalanceMinor": "51300000",
    "trends": [
      {
        "date": "2025-03-20",
        "incomeMinor": "2000000",
        "expenseMinor": "700000"
      }
    ],
    "expenseCategories": [
      {
        "categoryId": "food",
        "name": "Food & drinks",
        "amountMinor": "700000"
      }
    ],
    "recentTransactions": [
      {
        "id": "09bc5670-ff91-4bc8-99d1-1b9f3857768a",
        "accountId": "8cb221e4-7024-41c4-a8e3-dc30ff99f4c2",
        "accountName": "Daily cash",
        "categoryId": "food",
        "categoryName": "Food & drinks",
        "type": "expense",
        "title": "Lunch",
        "note": "",
        "amountMinor": 700000,
        "currency": "VND",
        "transactionDate": "2025-03-20",
        "status": "confirmed",
        "createdAt": "2025-03-20T12:00:00.000Z"
      }
    ]
  }
}
```

## Tests and production build

```powershell
$env:TEST_DATABASE_URL = "postgresql://USER:PASSWORD@127.0.0.1:5432/spendwise_test"
npm test
npm run test:db
npm run typecheck
npm run build
npm start
```

`TEST_DATABASE_URL` must point to a dedicated database whose name ends in `_test`. The database integration test applies/rechecks migrations and exercises auth, account ownership, transaction creation, filtering, updates, soft deletion, dashboard totals/trends/balances/status handling, and preservation of transaction history when accounts are archived.

Authentication rate limits are stored in memory per process. Use a shared rate-limit store before deploying multiple API instances.
