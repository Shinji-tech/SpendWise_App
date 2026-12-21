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

## Tests and production build

```powershell
npm test
$env:TEST_DATABASE_URL = "postgresql://USER:PASSWORD@127.0.0.1:5432/spendwise_test"
npm run test:db
npm run typecheck
npm run build
npm start
```

`TEST_DATABASE_URL` must point to a dedicated database whose name ends in `_test`. The database integration test applies/rechecks migrations and exercises auth, concurrent registration, account ownership, concurrent partial updates, and transaction-preserving archive behavior.

Authentication rate limits are stored in memory per process. Use a shared rate-limit store before deploying multiple API instances.
