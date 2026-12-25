import path from "node:path";

/** PostgreSQL connection string (Supabase: Project Settings > Database > Connection string > Transaction pooler). */
export const DATABASE_URL = process.env.DATABASE_URL ?? "";
/** Connections each server instance may open. Keep it small on serverless hosts. */
export const DB_POOL_MAX = Number(process.env.DB_POOL_MAX ?? 5);

/** Where uploaded receipt files go in local development when Supabase Storage isn't configured (outside /public). */
export const RECEIPTS_DIR = process.env.RECEIPTS_DIR ?? path.join(process.cwd(), "data", "receipts");

/** Supabase Storage for receipts (needed on Vercel, where there is no disk to keep files on). */
export const SUPABASE_URL = (process.env.SUPABASE_URL ?? "").replace(/\/+$/, "");
export const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY ?? "";
export const RECEIPTS_BUCKET = process.env.SUPABASE_RECEIPTS_BUCKET ?? "receipts";

/** Public address of the site, used in password-reset links. On Vercel set APP_URL to your https address. */
export const APP_URL = (process.env.APP_URL ?? "").replace(/\/+$/, "");

export const SESSION_COOKIE = "sw_session";
export const SESSION_DAYS = 30;

export const RESET_TOKEN_MINUTES = 60;

/**
 * Largest receipt file. Vercel rejects request bodies over about 4.5 MB, so the default is 4 MB; photos are shrunk in the
 * browser before they are uploaded, so this rarely matters. Raise it (NEXT_PUBLIC_MAX_RECEIPT_MB) when hosting somewhere without that limit.
 */
export const MAX_RECEIPT_MB = Number(process.env.NEXT_PUBLIC_MAX_RECEIPT_MB ?? 4); // the browser reads the same variable
export const MAX_RECEIPT_BYTES = MAX_RECEIPT_MB * 1024 * 1024;

/**
 * Receipt reader (the separate Python OCR service in receipt_ocr/, see README and DEPLOY.md).
 * Locally: `uvicorn api.app:app --port 8000` inside receipt_ocr/. In production it runs on its own host (e.g. a Hugging Face Space).
 */
export const OCR_API_URL = (process.env.OCR_API_URL ?? "http://localhost:8000").replace(/\/+$/, "");
/** The first request can be slow while the models load, so this is generous. */
export const OCR_TIMEOUT_MS = Number(process.env.OCR_TIMEOUT_MS ?? 55_000);
/** Shared secret sent to the OCR service so that only this app can use it. */
export const OCR_API_KEY = process.env.OCR_API_KEY ?? "";
