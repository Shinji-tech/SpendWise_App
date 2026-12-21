import { OCR_API_URL, OCR_TIMEOUT_MS } from "./config";
import { ApiError } from "./http";
import type { AccountId, TransactionCategory } from "@/lib/data";
import type { ReceiptSuggestion } from "@/lib/ocr";

export type { ReceiptSuggestion } from "@/lib/ocr";

const MAX_AMOUNT = 100_000_000_000;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/* ---------- calling the OCR service ---------- */

export async function ocrHealth(): Promise<"ready" | "loading" | "error" | "offline"> {
  try {
    const res = await fetch(`${OCR_API_URL}/api/health`, { signal: AbortSignal.timeout(3000), cache: "no-store" });
    if (!res.ok) return "error";
    const body = (await res.json()) as Json;
    if (body.status === "ready") return "ready";
    if (body.status === "loading" || body.status === "not_loaded") return "loading";
    return "error";
  } catch {
    return "offline";
  }
}

export async function runOcr(bytes: Buffer, mime: string, filename: string): Promise<Json> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), filename);

  let res: Response;
  try {
    res = await fetch(`${OCR_API_URL}/api/receipts/ocr`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(OCR_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    if (timedOut) throw new ApiError(504, "Reading the receipt took too long. Try again, or enter it by hand.");
    console.error("[ocr] can't reach the OCR service at", OCR_API_URL, err);
    throw new ApiError(503, "The receipt reader isn't running right now. Start the OCR service, or add the transaction by hand.");
  }

  if (!res.ok) {
    console.error("[ocr] service answered", res.status, await res.text().catch(() => ""));
    if (res.status === 413) throw new ApiError(413, "That photo is too large for the receipt reader.");
    if (res.status === 415 || res.status === 400 || res.status === 422) throw new ApiError(400, "The receipt reader couldn't open that image.");
    if (res.status === 503) throw new ApiError(503, "The receipt reader is still starting up. Try again in a minute.");
    throw new ApiError(502, "The receipt reader had a problem. Please try again.");
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ApiError(502, "The receipt reader sent an unexpected answer.");
  }
  if (!isObj(body)) throw new ApiError(502, "The receipt reader sent an unexpected answer.");
  return body;
}

/* ---------- turning the OCR answer into safe suggestions ---------- */

const strip = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase();

// Order matters: first match wins. Only obvious merchants are guessed; anything else is left for the user.
const CATEGORY_RULES: [TransactionCategory, RegExp][] = [
  ["transport", /\b(grab|be group|gojek|xanh sm|vinasun|mai linh|taxi|petrolimex|xang|shell|vetc|parking|gui xe)\b/],
  ["utilities", /\b(evn|dien luc|cap nuoc|nuoc sach|vnpt|viettel|fpt telecom|mobifone|vinaphone|internet|wifi)\b/],
  ["housing", /\b(tien nha|thue nha|rent|chung cu)\b/],
  [
    "food",
    /\b(highlands|starbucks|phuc long|the coffee house|cong ca phe|circle ?k|ministop|7[- ]?eleven|familymart|winmart|win ?mart|co\.?op ?mart|coopmart|bach hoa xanh|lotte ?mart|aeon|big c|go!|kfc|lotteria|jollibee|pizza|nha hang|quan|cafe|ca phe|coffee|pho|bun|com|tra sua|bakery|banh)\b/,
  ],
  ["shopping", /\b(uniqlo|shopee|lazada|tiki|thegioididong|the gioi di dong|dien may xanh|mobile world|fpt shop|watsons|guardian|miniso|zara|h&m)\b/],
];

function guessCategory(merchant: string | null): TransactionCategory | null {
  if (!merchant) return null;
  const m = strip(merchant);
  return CATEGORY_RULES.find(([, re]) => re.test(m))?.[0] ?? null;
}

function guessAccount(payment: unknown): AccountId | null {
  if (typeof payment !== "string") return null;
  const p = strip(payment);
  if (/wallet|momo|zalopay|vi dien tu/.test(p)) return "momo";
  if (/cash|tien mat/.test(p)) return "cash";
  if (/card|the|bank|transfer|chuyen khoan/.test(p)) return "vietcombank";
  return null;
}

function cleanDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) return null;
  const limit = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (value > limit || value < "2000-01-01") return null; // a misread year shouldn't become a "valid" date
  return value;
}

function cleanAmount(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > MAX_AMOUNT) return null;
  return Math.round(n);
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

export function toSuggestion(ocr: Json): ReceiptSuggestion {
  const meta = isObj(ocr.meta) ? ocr.meta : {};
  if (meta.status !== undefined && meta.status !== "ok") {
    throw new ApiError(422, "Couldn't read this photo. Try a flat, well-lit, in-focus picture of the whole receipt.");
  }

  const merchant = text(ocr.merchant_name, 60) || null;
  const items = Array.isArray(ocr.items) ? ocr.items.filter(isObj) : [];
  const names = items.map((i) => text(i.item_name, 40)).filter(Boolean).slice(0, 3);
  const note = names.join(", ").slice(0, 120);

  const flags: string[] = [];
  const review = isObj(ocr.review) ? ocr.review : {};
  if (Array.isArray(review.flags)) {
    for (const f of review.flags.filter(isObj).slice(0, 6)) {
      const field = text(f.field, 40);
      const reason = text(f.reason, 80);
      if (field || reason) flags.push([field, reason].filter(Boolean).join(": "));
    }
  }

  const suggestion: ReceiptSuggestion = {
    title: merchant,
    amount: cleanAmount(ocr.total_amount),
    date: cleanDate(ocr.receipt_date),
    category: guessCategory(merchant),
    account: guessAccount(ocr.payment_method),
    note,
    itemCount: items.length,
    flags,
  };
  if (suggestion.amount === null) flags.unshift("total_amount: not found");
  if (suggestion.date === null) flags.unshift("receipt_date: not found or not valid");
  if (suggestion.title === null) flags.unshift("merchant_name: not found");
  return suggestion;
}
