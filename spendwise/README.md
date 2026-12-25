# SpendWise

Personal expense manager. Next.js 14 (App Router) + Tailwind CSS 3 + TypeScript, with a real backend:
**PostgreSQL** (Supabase in production), **email + password login**, receipts in **Supabase Storage**, and a separate
Python **receipt reader** (OCR). Ready to deploy on Vercel: see **[DEPLOY.md](DEPLOY.md)**.

## Run it on your computer

```bash
npm install
cp .env.example .env.local     # Windows: copy .env.example .env.local
docker compose up -d db        # PostgreSQL on localhost:5432 (or point DATABASE_URL at any Postgres / a Supabase project)
npm run db:seed                # creates the tables and a demo account with sample data
npm run dev                    # http://localhost:3000
```

Demo login: `demo@spendwise.app` / `Demo1234`. Accounts you register yourself start empty.
`npm run db:reset` re-creates the demo account's data; `npm run db:migrate` only creates / updates the tables (the app also does this by itself the first time it connects). Without Supabase configured, receipt files are kept in `data/receipts/` (git-ignored).

Checks: `npm run typecheck`, `npm run test:analytics`, `npm run test:advisor`, `npm run test:accounts`, and with the server, the stand-in reader and Postgres running `npm run test:api` (116 API checks: auth, validation, isolation between users, receipts, categories, export, account deletion, scanning). Browser tests are in `e2e/` (Playwright, see below). The receipt reader has its own tests (`cd receipt_ocr && python -m pytest`).

### Going online

`DEPLOY.md` walks through Supabase (database + storage), a Hugging Face Space (the receipt reader) and Vercel (the site). `.github/workflows/ci.yml` runs the type-check, build and tests on every push; Vercel redeploys from GitHub automatically.

### Browser tests (optional)

```bash
npm i -D playwright && npx playwright install chromium
npm run build && npm run db:seed && npm start &          # a fresh database, and `npm run ocr:fake` for the scan tests
NODE_PATH=node_modules node e2e/e2e-settings.js /tmp     # each script prints ✓ lines; the folder is where screenshots go
```

## Screens

| Route              | Design file                       |
| ------------------ | --------------------------------- |
| `/register`        | SpendWise · Web · Register        |
| `/login`           | SpendWise · Web · Login           |
| `/forgot-password` | SpendWise · Web · Forgot password |
| `/dashboard`       | SpendWise · Web · Dashboard       |
| `/transactions`    | SpendWise · Web · Transaction (list, add and edit) |
| `/transactions/:id` | SpendWise Web · Transaction Details (receipt, line items, category, edit, delete, download) |
| `/scan-receipt`    | SpendWise · Web · Scan receipt (upload, processing, failure; needs the OCR service, see below) |
| `/scan-receipt/:id` | SpendWise · Web · Receipt review (check the original, correct fields, confirm or discard a scanned draft) |
| `/budgets`          | SpendWise · Web · Budgets (monthly limit per category, Create / Edit / Delete budget, empty and over-budget states) |
| `/goals`            | SpendWise · Web · Goals (saving goals, Add savings, Create / Edit / Delete goal, empty state) |
| `/analytics`        | SpendWise · Web · Analytics (month selector, category breakdown, income vs. expenses, month-to-month comparison, top merchants) |
| `/advisor`          | SpendWise · Web · Advisor (ask questions about your recorded money; three suggested questions; Clear chat) |
| `/accounts`         | SpendWise · Web · Accounts (balances per account, add / edit / delete account, monthly reconciliation, internal transfers, savings note) |
| `/accounts/:id`     | One account: balance breakdown, recent activity, edit, transfer, delete |
| `/settings`         | SpendWise · Web · Settings (profile, preferences, categories link, export your data, delete account, log out) |
| `/settings/categories` | SpendWise · Web · Categories (list, add, edit, merge with a review step) |

`/` redirects to `/dashboard` when logged in, otherwise to `/login`. `/reset-password?token=…` is the page the reset link opens.

## What's interactive

- Validation on blur and on submit (name, email format, password 8+ chars with a number), with focus moved to the first invalid field and a shake on failure
- Show/hide password toggle
- Loading states on every submit button
- Register ↔ Login ↔ Forgot password navigation
- Forgot password success state with a 30s resend cooldown
- "Continue with Google" shows a placeholder notice until OAuth is connected

## Dashboard

- Fits a 1440×800 screen without scrolling; reflows to a slide-out sidebar on mobile
- **Add transaction** (expense or income) updates every figure live: totals, balance, category bars, chart, budgets, recent list
- Search filters transactions as you type (press `/` to focus it)
- Floating **advisor bubble** (bottom-right). It shows the same conversation as the Advisor page and has an "Open full page" link; it hides itself on `/advisor`. See the Advisor section
- Account menu with log out (deletes the session on the server); logged-out visits redirect to `/login`
- Dashboard accent colour is `accent` in `tailwind.config.ts` (green; the advisor bubble stays blue via `blue-*` classes)
- Figures are computed in the browser from your transactions, which are loaded from the database. Budgets and Saving goals are still fixed sample values in `src/lib/data.ts` (they need their own tables later)

## Transactions

- Filters: search, type, category, account and date (presets or a custom range). Clicking a category in the table filters by it. "Clear filters" resets everything
- Sortable by date and amount, 10 records per page
- Click a posted transaction (or focus it and press Enter) to open its **detail page**: attached receipt (or a rebuilt preview when only the details were stored), line items, tax, discount, total, change category, **Download receipt**, Edit and Delete. Receipt drafts (Needs review) open **Receipt review** instead
- The same slide-over handles **Add** and **Edit**, and the top-bar "Add transaction" button opens it from any page
- Deleting asks "Delete this transaction?" first; saving shows "Transaction saved · Your balance and budgets are up to date."
- Receipt drafts (Needs review / Processing) are excluded from every total. Confirming one from the drawer posts it
- Receipt attach accepts JPG, PNG, WEBP or PDF up to 4 MB (large photos are shrunk in the browser first; PDFs can't be, and are refused above 4 MB because Vercel limits request bodies to about 4.5 MB. `NEXT_PUBLIC_MAX_RECEIPT_MB` changes it). The file is uploaded to the server and opened with **View receipt** (only its owner can open it)
- Add, edit, confirm and delete are saved to the database before the screen updates; server errors are shown in the drawer
- Earlier localStorage data is not migrated

## Budgets

- One monthly limit per category (Food & drinks, Transport, Shopping, Utilities, Housing, Other). It repeats every month; the page always shows the current month
- **Spent** = this month's confirmed expenses in that category. Receipt drafts are excluded until confirmed
- Status per card: **On track** (under 90%), **Near limit** (90-99%), **At limit** (exactly 100%), **Over budget** (above 100%). Each over-budget category gets a red banner
- The summary card shows combined spent / combined limit and what remains, plus counts ("5 category budgets · 1 over budget · 1 at limit")
- **Create budget** only offers categories that don't have a budget yet; **Edit budget** changes the limit (the category is fixed) and can delete the budget. Deleting never touches transactions
- Budgets are saved per user in the database (`budgets` table, migration 4). **New accounts start with no budgets** (the Dashboard and Advisor handle that); `npm run db:seed` adds the 5 demo budgets to the demo account
- The Dashboard's Budget usage card and "Budget remaining" tile now read these saved budgets, and so does the Advisor

## Analytics

- Everything is computed in the browser from your **confirmed** transactions (`src/lib/analytics.ts`); receipt drafts never count
- The month selector lists the current month plus every earlier month that has confirmed transactions. The current month is "month to date" (e.g. `1–16 Dec`), earlier months are complete
- **Category breakdown**: donut of that month's expenses, shares to one decimal (e.g. Housing 69.4%), with the amounts. Hover or focus a legend row to see its amount in the centre
- **Income vs. expenses**: the previous month's total against the selected month
- **Month-to-month comparison**: both months' income, expenses and net income, plus the expense change in đồng and percent. For the current month it says "so far" and that no full-month forecast is implied; if the previous month has no data it says so instead of comparing
- **Top merchants**: expenses grouped by name (ignoring capitals and spacing), ranked by amount, top 10, with the category of each merchant's largest purchase
- `npm run test:analytics` checks these calculations against the numbers in the Analytics design

## Goals

- A goal has a name, a target amount and a deadline. **Saved** is the sum of the savings you add to it; each saving has an amount, a date and an optional note
- Savings are **earmarked, not transactions**: adding one never changes a balance, a budget or a chart (the page says so, as in the design)
- **Suggested per month** = what is left to save ÷ the calendar months from this month to the deadline month (both included), rounded up to the next 1,000đ. A goal whose deadline has passed shows "Deadline passed"; a full goal shows "Goal reached" and Add savings is disabled
- The percentage never rounds up to 100% before the goal is really full
- You can't save more than what is left (the message tells you how much is left). Editing a goal can't set the target below what is already saved
- **Edit goal** also lists the savings added so far, so a mistaken one can be removed. Deleting a goal deletes its savings history but never touches balances
- Saved per user in the database (`goals` and `goal_contributions`, migration 5). **New accounts start with no goals**; `npm run db:seed` adds two demo goals whose dates are relative to today
- The Dashboard's Saving goals card and the Advisor read these goals

## Advisor

- The sidebar's **Advisor** opens a full page: three suggested questions (food this month, compare with last month, am I on track for my goal), the conversation, and a message box (Enter sends, Shift+Enter adds a line, 300 characters max)
- It is **rule-based, not AI**: `src/lib/advisor.ts` reads the question for a topic (a category, month comparison, budgets, goals, balance, income, biggest expense, receipts waiting for review) and answers with numbers from your own records. It never invents a figure; if it doesn't know it says so. The card is therefore titled "Financial Advisor", not "AI Financial Advisor"
- Receipt drafts are never counted, and an answer says when drafts were left out. Savings goals use their saved amount and deadline; the advisor says it can't see your future income
- The conversation lives in memory only (`src/lib/advisor-store.tsx`): nothing you ask is saved, a refresh starts a new one, and **Clear chat** empties it. The floating bubble and the page share it
- To use a real model later, replace the body of `answerQuestion` and keep its signature (`question`, `{transactions, summary, goals, now}` → text)
- `npm run test:advisor` checks the answers against the Advisor design's examples, drafts, empty data and odd input

## Accounts

- Every user starts with **Cash**, **Vietcombank** (bank) and **MoMo** (e-wallet), each at 0đ. **Add account** creates more (cash, bank account or e-wallet; at most 20). A bank or e-wallet can carry its **last 4 digits only** ("Bank · ending 4826"), never a full account number. Names are unique per user (capitals ignored)
- Nothing is connected to a bank: balances are **tracked by hand**. An account's balance = its **starting balance** (what it held before your first recorded transaction) + confirmed income − confirmed expenses + transfers in − transfers out. Receipt drafts are never counted
- **Transfer between accounts** moves money between two of your own accounts. A transfer is **not** a transaction: it never appears in income, expenses, budgets, analytics, the advisor or the Transactions list, and it never changes the total balance. It can be deleted (not edited: delete and add again). If it is more than the recorded balance of the source account you get a warning, not a block, because your records may simply be behind
- **Reconciliation** (the month so far): opening balance on the 1st (all starting balances + everything recorded before that day) + recorded income − confirmed expenses = current balance, which is checked against the sum of your accounts. The page also lists this month's transfers and each account's expenses
- **View account** opens `/accounts/:id`: the balance breakdown (starting balance, income, expenses, transfers in and out), the 10 latest items, a link to the Transactions list filtered to that account (`/transactions?account=<id>`), **Edit account** (name, type, last 4, starting balance) and **Delete account**
- An account **can only be deleted when nothing uses it** (no transactions, drafts or transfers) and never the last one, so no history is lost silently. The message says what still uses it
- The Dashboard's Balance tile = all starting balances + all confirmed income − expenses, so it always equals the Accounts total
- Receipt scanning guesses the account from the payment method; if that account isn't one of yours (renamed or deleted) the draft gets your first account and an "Choose the account you paid with" flag
- Saved per user in `accounts` and `transfers` (migration 6). `npm run test:accounts` checks the maths against the Accounts design (Cash 850,000 / Vietcombank 13,950,000 / MoMo 80,000, total 14,880,000, opening 7,200,000)
- **Upgrading from an earlier step:** migration 6 gives every existing user the three accounts at 0đ and rebuilds the `transactions` table so `account` and `category` are plain text (needed for custom accounts now and custom categories in the Settings step). Receipt line items and all your data are kept; the migration checks foreign keys and aborts, rolled back, if anything would be left dangling
- The demo account shows the design's numbers: its last month's cash and MoMo purchases were moved to Vietcombank in the sample data so the account balances match the design

## Settings and Categories

- **Profile**: change your name any time. Changing your **email** asks for your **current password** (wrong tries are limited to 5 per 15 minutes), because the email is how you log in and reset your password. There is no change-password screen in the design, so none was added
- **Preferences**: currency and language are saved per user, but only **VND** and **English** are offered for now ("other currencies and languages aren't available yet"). The server refuses any other value
- **Categories** (`/settings/categories`): every user starts with Food & drinks, Transport, Shopping, Utilities, Housing, Other (expense) and Income. **Add** a category (name up to 30 characters, unique per user ignoring capitals, type expense or income, one of 13 icons), **edit** its name and icon (the type can't change). Built-in categories can be renamed too. At most 40 per user
- **Removing a category = merging it.** There is no plain delete, so no record is ever left without a category. **Merge** shows a review first (how many confirmed records and receipt drafts move, how much money, and what happens to budgets) and changes nothing until you confirm. It only merges categories of the same type, and it all happens in one database transaction. Budgets: if only the removed category had a budget it moves to the target; if both have one, the target keeps its own and the other is removed
- Categories are used everywhere: the Add/Edit transaction drawer (expense vs income lists), filters, Budgets, Analytics, Dashboard, the Advisor (it understands your own category names) and receipt scanning (if the OCR guess isn't one of your categories the draft gets "Other" or your first expense category and a "Choose a category" flag)
- **Export your data**: a ZIP with `transactions.csv`, `receipt_items.csv`, `transfers.csv`, `accounts.csv`, `budgets.csv`, `goals.csv`, `goal_savings.csv`, `categories.csv`, a `README.txt` and a `receipts/` folder with the original receipt images (150 MB cap). The date range (all time, this month, last month, last 3 months, this year, custom) applies to transactions, transfers and goal savings; accounts, budgets, goals and categories are exported as they are today. Files are UTF-8 with a BOM so Excel shows Vietnamese correctly, and any cell starting with `= + - @` is prefixed with `'` so a hostile merchant name can't run as a spreadsheet formula. Limited to 10 exports an hour
- **Delete account** asks for your password, then permanently deletes the profile, every record and every stored receipt file, ends the session and returns to the login page with a confirmation. The same email can be registered again afterwards (it starts empty)
- **Log out** ends the session on the server
- Saved in `categories` plus `users.currency` / `users.language` (migration 7). **Upgrading:** every existing user gets the 7 default categories, VND and English; nothing else changes
- `npm run test:api` covers categories, profile, preferences, export and account deletion; `npm run test:advisor` includes custom and merged categories

## Backend

### Database (PostgreSQL via `pg`, plain SQL; Supabase in production)

| Table            | Purpose |
| ---------------- | ------- |
| `users`          | name, unique email (case-insensitive), bcrypt password hash, currency and language preference |
| `sessions`       | one row per logged-in browser: SHA-256 of the cookie token, user, expiry (30 days) |
| `password_resets`| SHA-256 of the reset token, user, expiry (1 h), used-at |
| `transactions`   | one row per transaction, always tied to a `user_id`; amount is an integer in đồng; receipt metadata + stored file name; optional printed details (address, time, number, subtotal, tax, discount) |
| `transaction_items` | line items of a receipt (name, quantity, unit price, total) |
| `accounts`       | the user's accounts: name, type, last 4 digits, starting balance (`user_id` + `id` is the key) |
| `transfers`      | money moved between two of the user's own accounts (never a transaction) |
| `categories`     | the user's categories: name (unique per user), type (expense / income), icon (`user_id` + `id` is the key) |

The schema is created automatically on first start. Later changes are added to the `MIGRATIONS` list in `src/server/schema.ts` (never edit an old one).

`db/schema.sql` is the same schema as one plain SQL file (regenerate with `npx tsx scripts/export-schema.ts`). Use it only if you'd rather create the tables by hand in the Supabase SQL editor; the app does not need it.

How the tables are linked: every table has a `user_id` that references `users` with `ON DELETE CASCADE` (deleting an account removes all its data); line items, goal contributions and sessions reference their parent the same way; and a transaction's, budget's or transfer's category / account references `categories` / `accounts` on `(user_id, id)`, so the database refuses unknown ones and refuses deleting a category or account that is still in use (the app merges or moves records first). Dates are `DATE` columns and `review_flags` is `JSONB`.

### API

| Method & path | What it does |
| ------------- | ------------ |
| `POST /api/auth/register` | create account, log in |
| `POST /api/auth/login` | log in (rate limited) |
| `POST /api/auth/logout` | delete the session |
| `GET /api/auth/me` | current user |
| `POST /api/auth/forgot-password` | create a reset link (always answers 200) |
| `POST /api/auth/reset-password` | set a new password with a reset token |
| `GET/POST /api/transactions` | list / create, optionally with receipt `details` (address, time, number, subtotal, tax, discount, items) |
| `GET /api/transactions/:id` | one transaction with its receipt details |
| `PATCH/DELETE /api/transactions/:id` | edit / delete (404 if it isn't yours) |
| `POST/GET/DELETE /api/transactions/:id/receipt` | upload / open / remove the receipt file |
| `GET/POST /api/budgets` | list / create a budget `{category, limit}` (one per category) |
| `GET/PATCH/DELETE /api/budgets/:id` | read / change the limit / delete (404 if it isn't yours) |
| `GET/POST /api/goals` | list / create a goal `{name, target, deadline}` |
| `GET/PATCH/DELETE /api/goals/:id` | goal with its savings / edit / delete |
| `GET/POST /api/goals/:id/contributions` | list savings / add savings `{amount, date, note}` (never more than what is left) |
| `DELETE /api/goals/:id/contributions/:cid` | remove one saving |
| `GET/POST /api/accounts` | list accounts **and transfers** / add an account `{name, kind, last4, opening}` |
| `GET/PATCH/DELETE /api/accounts/:id` | read / edit / delete (refused while it is used, and for the last account) |
| `POST /api/transfers` | record a transfer `{from, to, amount, date, note}` |
| `DELETE /api/transfers/:id` | delete a transfer |
| `GET/POST /api/categories` | list / add a category `{name, type, icon}` |
| `GET/PATCH /api/categories/:id` | read / edit name and icon |
| `POST /api/categories/merge` | `{from, into, dryRun}`: preview (`dryRun: true`) or carry out a merge |
| `GET/PATCH/DELETE /api/user` | profile / save profile (email change needs `currentPassword`) / delete the account (needs `password`) |
| `PATCH /api/user/preferences` | `{currency, language}` (VND and English only) |
| `GET /api/export?from=&to=` | download the ZIP of your data (10 an hour) |

### Security notes

- Passwords: bcrypt (cost 12). Login errors are identical for "no such email" and "wrong password", and take the same time
- Session: random 256-bit token in an `httpOnly`, `SameSite=Lax` cookie (`Secure` automatically on https). The database stores only its hash, so a leaked database can't hijack sessions. Logout and password reset delete sessions on the server
- Every API call checks the session and filters by `user_id`. Pages are protected twice: middleware (cookie present?) and the `(app)` layout (cookie valid in the database?)
- Writes require a same-origin request and a JSON body; all input is validated on the server (amount, date, category/type, status rules)
- Rate limits: login (per email+IP and per email), register, forgot/reset password, export, scanning. The counters are stored in the database (`rate_limits`), so they hold across Vercel's many servers
- Receipts: type is checked from the file's real bytes (not its name), size capped, kept in a **private** Supabase Storage bucket (or outside `public/` locally) and served only through the app to their owner with `nosniff`. The browser never receives a storage address or key
- Every database table has Row Level Security on with no policies, so Supabase's public Data API can read nothing; only the app's own connection can. The Supabase secret key is only used on the server
- Password-reset links are built from `APP_URL`, not from the request's `Host` header, and the email is sent after the answer so timing doesn't reveal which emails have accounts
- The OCR service answers only requests that carry the shared `OCR_API_KEY`
- Security headers set in `next.config.mjs`

### Known limitations (before you deploy)

- **Password-reset emails need an SMTP account** (`SMTP_URL`, see DEPLOY.md). Without it the link is only written to the server log
- "Continue with Google" is still a placeholder
- Receipt reading depends on the separate OCR service (`receipt_ocr/`). Its accuracy on real receipts hasn't been measured (see its README), so every scan is a draft you must review. On the free Hugging Face tier it sleeps when idle and reads a receipt in roughly 10 to 40 seconds
- Free Supabase projects pause after a week of inactivity and are capped at 500 MB of data
- Changing the email asks for the password, but there is no "change password" screen (not in the design)
- Back up the database (Supabase has daily backups on paid plans; `pg_dump` works on the free one)

## Receipt scanning (OCR)

The reader is the Python project in `receipt_ocr/` (PaddleOCR detection + VietOCR, FastAPI). SpendWise talks to it over HTTP:

```
browser ─ photo ─▶ POST /api/receipts/scan (SpendWise, login required)
                        └─▶ POST {OCR_API_URL}/api/receipts/ocr   (Python service; needs the shared x-api-key when OCR_API_KEY is set)
SpendWise saves a DRAFT (status needs_review) with the photo, line items and review flags
browser ─▶ /scan-receipt/:id  (Receipt review) ─ Confirm and save ─▶ posted to balances, budgets, analytics
                                               └ Discard ─▶ draft and photo deleted
```

Run both side by side:

```bash
# terminal 1: the OCR service (inside the receipt_ocr folder, with its virtual environment), or: docker compose --profile ocr up -d ocr
uvicorn api.app:app --port 8000
# terminal 2: SpendWise
npm run dev
```

Set `OCR_API_URL` (default `http://localhost:8000`), `OCR_API_KEY` (same value as the service's, when it has one) and `OCR_TIMEOUT_MS` (default 55000) in `.env.local` if yours differs. On the internet the service is built and hosted from `receipt_ocr/Dockerfile` (DEPLOY.md). No Python service handy? `npm run ocr:fake` starts a stand-in that always "reads" the same sample receipt, so you can try the screens.

- The Scan receipt page shows whether the reader is ready, starting or offline, and gives friendly errors for unreadable photos
- The browser never talks to the OCR service directly: SpendWise checks the login, rate-limits (30 scans per hour per user), accepts JPG/PNG/WEBP up to 4 MB checked by real file type, and forwards the photo under its own file name with the shared API key. A public OCR service must have `OCR_API_KEY` set
- Everything the service returns is treated as untrusted: amounts must be positive whole numbers, dates real and not in the future, text is length-limited, and anything doubtful becomes "not found" instead of a guess. Raw OCR text and boxes are not sent to the browser
- A scan **creates a draft**, so it survives a page refresh and shows in Transactions as "Needs review". Drafts are excluded from every balance, budget and chart until you press **Confirm and save**
- Receipt review compares the *extracted total* with the *computed total* (sum of line items − discount; tax is treated as already included in prices). When they differ, the page shows an amber banner and **Confirm and save stays disabled** until you correct the total or press **Use computed total**. Line items can be edited ("Add or edit line items")
- Fields the reader was unsure about (merchant, date, total, items, category, account) are highlighted amber; they clear as you edit them
- Category is guessed only from well-known merchants (Highlands, Grab, EVN, Uniqlo, …) and the account from the payment method; otherwise the field falls back to Other / Cash **and is flagged**
- If nothing usable is read (no total and no items), the page shows "We couldn't read this receipt", nothing is saved, and **Enter manually** opens the Add drawer with your file attached
- The upload percentage is real; once the photo is sent the OCR works without any percentage, so the bar becomes an indeterminate animation. **Cancel scan** aborts the request and no draft is created
- PDFs can be uploaded on the Scan page but the reader only supports images, so they go to manual entry with the PDF attached
- `SMOKE_OCR_URL=http://localhost:8000 npm run test:api` (or `npm run test:scan`) adds the scan checks, with the stand-in service running

## Structure

```
src/
  app/            pages: login, register, forgot/reset-password, (app)/ for signed-in screens; api/ for the backend routes
  components/     shell (AppShell, Sidebar), dashboard/, transactions/, auth/ forms, icons
  lib/            api + auth (browser clients), store, data, finance, transactions (filters), advisor, validators, format
  server/         database (Postgres + migrations in schema.ts), sessions, password hashing, rate limiting, validation, receipts / storage, mailer (server only)
scripts/          seed.ts (demo data), migrate.ts, api-smoke-test.mjs, fake-ocr-server.mjs, fake-supabase-storage.mjs
e2e/              Playwright browser tests
receipt_ocr/      the Python receipt reader (FastAPI, Dockerfile, its own tests)
DEPLOY.md         Vercel + Supabase + Hugging Face guide
```
