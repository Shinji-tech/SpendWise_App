# SpendWise (frontend)

Next.js 14 (App Router) + Tailwind CSS 3 + TypeScript.

## Run it

```bash
npm install
npm run dev      # http://localhost:3000
```

## Screens

| Route              | Design file                       |
| ------------------ | --------------------------------- |
| `/register`        | SpendWise · Web · Register        |
| `/login`           | SpendWise · Web · Login           |
| `/forgot-password` | SpendWise · Web · Forgot password |
| `/dashboard`       | SpendWise · Web · Dashboard       |
| `/transactions`    | SpendWise · Web · Transaction (list, add and edit) |
| `/scan-receipt`    | Upload a receipt image, review OCR suggestions, and add an expense |
| `/budgets`, `/goals`, … | Placeholders (not designed yet) |

`/` redirects to `/login`.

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
- Floating **advisor bubble** (bottom-right, also opened from the sidebar). `src/lib/advisor.ts` answers from your recorded numbers; replace `answerQuestion` with a real AI call when ready
- Account menu with log out; unauthenticated visits redirect to `/login`
- Dashboard accent colour is `accent` in `tailwind.config.ts` (blue, as in the design). Point it at the `brand` green to match the auth screens
- Demo data lives in `src/lib/data.ts` and is stored in localStorage (`spendwise.transactions.v1`)

## Transactions

- Filters: search, type, category, account and date (presets or a custom range). Clicking a category in the table filters by it. "Clear filters" resets everything
- Sortable by date and amount, 10 records per page
- Click a row (or focus it and press Enter) to edit. The same slide-over handles **Add** and **Edit**, and the top-bar "Add transaction" button opens it from any page
- Receipt drafts (Needs review / Processing) are excluded from every total. Confirming one from the drawer posts it
- Receipt attach accepts JPG, PNG or PDF up to 10 MB. Only the file name, type and size are stored in the browser; wire real upload to your backend
- Storage key is `spendwise.transactions.v2`. Entries from v1 are migrated automatically

## Receipt OCR (Python + Next.js)

The receipt scanner sends images through a Next.js server route to the FastAPI OCR service. Run both services in separate terminals from the `spendwise` folder.

```powershell
# Terminal 1: Python OCR API
Set-Location .\receipt_ocr
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn api.app:app --reload --port 8000

# Terminal 2: Next.js (from the spendwise folder)
npm run dev
```

Open `/scan-receipt` in SpendWise. The OCR service defaults to `http://127.0.0.1:8000`; set the server-side `OCR_API_URL` environment variable if it runs elsewhere. The Python service loads its OCR models on startup, which can take time on the first run; uploads return an error until it is ready. Image files up to 10 MB (JPG, PNG, WEBP, BMP) are supported for scanning. The app stores only the receipt filename, size, and type with the transaction; the uploaded image itself is not persisted.

The Python API defaults to `paddle_vietocr`, whose optional dependencies and model weights may need to be installed/downloaded separately; see [receipt_ocr/README.md](./receipt_ocr/README.md) for engine setup and troubleshooting. Receipt extraction is a suggestion: the user must review and confirm the merchant, total, date, category, and account before the expense is saved.

## Mock backend

`src/lib/auth.ts` stores accounts and the session in `localStorage` so the whole flow works with no server.
Swap its four functions (`registerUser`, `loginUser`, `requestPasswordReset`, `signOut`/`getSession`) for real API calls when you're ready.

## Structure

```
src/
  app/            routes: register, login, forgot-password, and (app)/ for signed-in screens
  components/     shell (AppShell, Sidebar), dashboard/, transactions/, auth pieces, icons
  lib/            auth (mock), store, data, finance, transactions (filters), advisor, validators, format
```
