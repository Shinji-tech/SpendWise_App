# Deploying SpendWise (Vercel + Supabase + Hugging Face)

Three free services, each doing one job:

| Part | Where | Why there |
| --- | --- | --- |
| The website and its API | **Vercel** | Runs Next.js. Has no permanent disk, so it can't hold the database or the receipt photos. |
| Database **and** receipt photos | **Supabase** (Postgres + Storage) | Permanent data that survives restarts and works from many short-lived servers. |
| Receipt reader (OCR) | **Hugging Face Space** (Docker) | PaddleOCR + PyTorch are far too big for Vercel and need a long-running Python process. |

You need accounts on GitHub, Vercel, Supabase and Hugging Face (all free). Do the steps in this order. Total time: about 45 minutes, most of it waiting for the OCR image to build.

---

## 1. Supabase (database + receipt storage)

1. supabase.com → **New project**. Pick the region closest to your users (Singapore for Vietnam) and **write down the database password** you choose (letters and digits only is easiest).
2. **Connect** button (top bar) → **Transaction pooler** → copy the connection string. It looks like
   `postgresql://postgres.abcdefghijkl:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres`
   Replace `[YOUR-PASSWORD]` with your password. This is `DATABASE_URL`. (Use the *pooler* address, not "Direct connection": the pooler works with Vercel's IPv4 network and many short-lived servers.)
3. **Project Settings → API** (or **API Keys**): copy the **Project URL** (`SUPABASE_URL`) and the **secret** key, also called `service_role` (`SUPABASE_SERVICE_ROLE_KEY`). It is a server-side secret: it never goes in the browser, never in git.
4. Nothing else to set up. The tables are created automatically the first time the app connects (or run `npm run db:migrate`), and the private `receipts` storage bucket is created on the first upload. Every table has Row Level Security switched on with no policies, so Supabase's public API can't read your data; only the app, using the connection string, can.

## 2. Receipt reader on Hugging Face

1. huggingface.co → **New Space** → name `spendwise-ocr` → SDK **Docker** (Blank) → hardware **CPU basic · free** → **Public** (a private Space needs a Hugging Face token on every call; the API key below protects it instead).
2. **Settings → Variables and secrets → New secret**: name `OCR_API_KEY`, value a long random string (for example 40 random characters from a password generator). Keep a copy: Vercel needs the same value.
3. Put the contents of the `receipt_ocr/` folder (the folder's *contents*, so `Dockerfile` is at the top) into the Space's git repository, with `receipt_ocr/deploy/HF_SPACE_README.md` saved as the Space's `README.md`. Easiest from your computer:
   ```bash
   git clone https://huggingface.co/spaces/YOUR-NAME/spendwise-ocr
   cd spendwise-ocr
   # copy everything from SpendWise's receipt_ocr/ into this folder (not data/ or results/ if they hold real receipts)
   cp deploy/HF_SPACE_README.md README.md
   git add . && git commit -m "OCR service" && git push
   ```
   (Hugging Face asks for your username and an access token with *write* permission as the password.)
4. The Space builds the image (10 to 20 minutes the first time: it downloads PyTorch, Paddle and the model weights), then shows **Running**. Open `https://YOUR-NAME-spendwise-ocr.hf.space/api/health`: after the models load it says `"state": "ready"`.
5. The address to use in Vercel is `https://YOUR-NAME-spendwise-ocr.hf.space` (`OCR_API_URL`).

**Free-tier behaviour to know about:** a free Space goes to sleep after about 48 hours without visitors. The first scan afterwards has to wake it and reload the models (a few minutes), during which the Scan page shows "starting up". **Open the `/api/health` address a few minutes before a demo.** Reading one receipt on 2 CPU cores takes roughly 10 to 40 seconds.

## 3. GitHub

Push the project to GitHub (you already have). Make sure `.env.local` and `.env` are **not** committed (they are in `.gitignore`).

## 4. Vercel

1. vercel.com → **Add New… → Project** → import the GitHub repository.
   If the repository keeps the app in a sub-folder (`spendwise/` on your `Transaction` branch), set **Root Directory** to that folder. Vercel detects Next.js by itself.
2. Before pressing Deploy, open **Environment Variables** and add:

   | Name | Value |
   | --- | --- |
   | `DATABASE_URL` | the Supabase pooler string from step 1 |
   | `SUPABASE_URL` | Project URL |
   | `SUPABASE_SERVICE_ROLE_KEY` | the secret key |
   | `OCR_API_URL` | `https://YOUR-NAME-spendwise-ocr.hf.space` |
   | `OCR_API_KEY` | the same secret you gave the Space |
   | `APP_URL` | `https://YOUR-PROJECT.vercel.app` (you can add it after the first deploy, then redeploy) |
   | `SMTP_URL`, `MAIL_FROM` | optional, for password-reset emails (see below) |

3. **Deploy**. When it finishes, open the address. Register an account, or load the demo data (next step).
4. **Settings → Functions**: check that the function region is Singapore (`sin1`, set in `vercel.json`) and, ideally, that it matches your Supabase region. If you put Supabase elsewhere, change `regions` in `vercel.json`.

### Demo data (optional)

From your computer, with the project installed (`npm install`) and the same `DATABASE_URL` in `.env.local`:

```bash
npm run db:seed      # creates demo@spendwise.app / Demo1234 with sample transactions
```

### Password-reset emails (optional)

Without `SMTP_URL`, "Forgot password" still answers normally but no email is sent (the link goes to the log). The simplest working setup is a Gmail account with an **app password** (Google Account → Security → 2-Step Verification → App passwords):

```
SMTP_URL=smtps://yourname%40gmail.com:the-16-letter-app-password@smtp.gmail.com:465
MAIL_FROM="SpendWise <yourname@gmail.com>"
APP_URL=https://YOUR-PROJECT.vercel.app
```

Always set `APP_URL` in production: the reset link in the email is built from it, so nobody can aim it at another site by faking the `Host` header.

---

## Checklist after the first deploy

- [ ] `/login` loads over https; register a new account; it lands on the empty dashboard.
- [ ] Add a transaction, refresh: it is still there (the database works).
- [ ] Attach a receipt photo to a transaction, open it again, delete it (storage works).
- [ ] Scan receipt page says the reader is **ready** (not offline). Scan a real Vietnamese receipt, review, confirm.
- [ ] Settings → Export data downloads a ZIP that contains the receipt image.
- [ ] Forgot password sends an email (if you set up SMTP).
- [ ] In Supabase → Table editor: each table shows the "RLS enabled" badge.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Pages show "Something went wrong" and the Vercel log says `DATABASE_URL is not set` | The variable is missing, or you added it after the deploy: redeploy. |
| `password authentication failed` | Wrong password in `DATABASE_URL`, or special characters not URL-encoded (`@` → `%40`, `#` → `%23`, `/` → `%2F`). |
| `getaddrinfo ENOTFOUND db.xxxx.supabase.co` or a timeout | You used the *Direct connection*; use the **Transaction pooler** string. |
| Receipt upload fails with 500 and the log mentions Storage | `SUPABASE_URL` or the secret key is wrong. Don't use the `anon` key: it can't write. |
| Scan page says the reader is **offline** | The Space is asleep or still building; open its `/api/health` and wait for `ready`. Check `OCR_API_URL` has no trailing path. |
| Scan fails with "the receipt reader had a problem" | `OCR_API_KEY` differs between Vercel and the Space (the Space answers 401). |
| Scan stops after about a minute | The free Space was cold. Try again once `/api/health` says `ready`. |
| Photos over 4 MB are refused | PDFs can't be shrunk in the browser. Photos are shrunk automatically. Vercel limits request bodies to about 4.5 MB. |

## Limits of this free setup (good to mention in a report)

- Free Supabase projects pause after a week without activity (resume them from the dashboard) and have a 500 MB database / 1 GB storage limit.
- The OCR Space sleeps when idle and is slow on 2 CPU cores. A paid GPU or a dedicated server removes both limits without code changes: only `OCR_API_URL` changes.
- The rate limiter lives in the database, so it works across Vercel's servers, but it adds a small query to each login.
- OCR accuracy on real receipts has not been measured (see `receipt_ocr/README.md`): always review a scan before confirming.
