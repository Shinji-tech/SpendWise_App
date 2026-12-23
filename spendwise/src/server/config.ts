import path from "node:path";

/** Where the SQLite database file lives. Override with DATABASE_PATH. */
export const DB_PATH = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "spendwise.db");

/** Where uploaded receipt files are stored (outside /public, so they are never served directly). */
export const RECEIPTS_DIR = process.env.RECEIPTS_DIR ?? path.join(process.cwd(), "data", "receipts");

export const SESSION_COOKIE = "sw_session";
export const SESSION_DAYS = 30;

export const RESET_TOKEN_MINUTES = 60;

export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

/**
 * Receipt reader (the separate Python OCR service, see README). Start it with
 * `uvicorn api.app:app --port 8000` inside the receipt_ocr folder.
 */
export const OCR_API_URL = (process.env.OCR_API_URL ?? "http://localhost:8000").replace(/\/+$/, "");
/** The first request can be slow while the models load, so this is generous. */
export const OCR_TIMEOUT_MS = Number(process.env.OCR_TIMEOUT_MS ?? 120_000);
/** Shared secret for a remotely hosted OCR service. */
export const OCR_API_KEY = process.env.OCR_API_KEY ?? "";
