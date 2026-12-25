import { OCR_API_KEY, OCR_API_URL, OCR_TIMEOUT_MS } from "./config";
import { ApiError } from "./http";
import type { AccountId, LineItem, ReceiptDetails, ReviewField, ReviewFlag, TransactionCategory } from "@/lib/data";
import type { TransactionFields } from "./validation";

const MAX_AMOUNT = 100_000_000_000;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/* ---------- calling the OCR service ---------- */

export async function ocrHealth(): Promise<"ready" | "loading" | "error" | "offline"> {
  try {
    const res = await fetch(`${OCR_API_URL}/api/health`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) return "error";
    const body = (await res.json()) as Json;
    const state = body.state ?? body.status; // the real service says "state", the test stand-in says "status"
    if (state === "ready") return "ready";
    if (state === "loading" || state === "not_loaded") return "loading";
    return "error";
  } catch (err) {
    // No answer within a few seconds = a sleeping hosted reader that is starting up; a refused connection = not running.
    return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError") ? "loading" : "offline";
  }
}

export async function runOcr(bytes: Buffer, mime: string, filename: string): Promise<Json> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), filename);

  const deadline = Date.now() + OCR_TIMEOUT_MS;
  const post = () =>
    fetch(`${OCR_API_URL}/api/receipts/ocr`, {
      method: "POST",
      body: form,
      headers: OCR_API_KEY ? { "x-api-key": OCR_API_KEY } : undefined,
      signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now())),
      cache: "no-store",
    });

  let res: Response;
  try {
    res = await post();
    if (res.status === 503) {
      // A hosted reader that has been idle is asleep and needs a minute to load its models. Wake it, wait, retry once.
      const left = deadline - Date.now();
      if (left > 5000) {
        await res.arrayBuffer().catch(() => undefined);
        await fetch(`${OCR_API_URL}/api/health?wait=${Math.min(55, Math.floor(left / 1000) - 3)}`, {
          signal: AbortSignal.timeout(left - 1000),
          cache: "no-store",
        }).catch(() => undefined);
        if (deadline - Date.now() > 2000) res = await post();
      }
    }
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    if (timedOut) throw new ApiError(504, "Reading the receipt took too long. Try again, or enter it by hand.");
    console.error("[ocr] can't reach the OCR service at", OCR_API_URL, err);
    throw new ApiError(503, "The receipt reader isn't running right now. Start the OCR service, or add the transaction by hand.");
  }

  if (!res.ok) {
    console.error("[ocr] service answered", res.status, await res.text().catch(() => ""));
    if (res.status === 401 || res.status === 403) throw new ApiError(502, "The receipt reader refused our key. Check that OCR_API_KEY matches the OCR service's OCR_API_KEY, then restart the website.");
    if (res.status === 404) throw new ApiError(502, "The receipt reader address looks wrong. Check OCR_API_URL (no trailing slash).");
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

/* ---------- turning the OCR answer into a draft transaction ---------- */

const strip = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase();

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

function money(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > MAX_AMOUNT) return null;
  return Math.round(n);
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

function fieldOf(name: string): ReviewField {
  const n = name.toLowerCase();
  if (n.includes("merchant")) return "merchant";
  if (n.includes("date")) return "date";
  if (n.includes("total") || n.includes("amount")) return "total";
  if (n.includes("item") || n.includes("quantity") || n.includes("price")) return "items";
  return "general";
}

function readable(reason: string): string {
  const r = reason.toLowerCase();
  if (r.includes("low")) return "Low confidence · check against the receipt";
  if (r.includes("missing") || r.includes("not_found")) return "Not found on the receipt";
  return reason || "Please check this";
}

export type OcrDraft = { fields: TransactionFields; details: ReceiptDetails; flags: ReviewFlag[] };

/**
 * Turns the reader's answer into a draft transaction. Nothing the reader says is trusted blindly:
 * values are validated, anything doubtful is left out and flagged for the user to fill in.
 * Throws a 422 when there is nothing usable (no total and no items) so the user is told to enter it by hand.
 */
export function toDraft(ocr: Json): OcrDraft {
  const unreadable = () =>
    new ApiError(422, "We couldn't read this receipt. Nothing has been saved.", { code: "unreadable" });

  const meta = isObj(ocr.meta) ? ocr.meta : {};
  if (meta.status !== undefined && meta.status !== "ok") throw unreadable();

  const flags: ReviewFlag[] = [];
  const flag = (field: ReviewField, message: string) => {
    if (!flags.some((f) => f.field === field && f.message === message)) flags.push({ field, message });
  };

  // --- line items
  const rawItems = Array.isArray(ocr.items) ? ocr.items.filter(isObj).slice(0, 100) : [];
  const items: LineItem[] = [];
  let skipped = 0;
  let qtyAssumed = 0;
  for (const raw of rawItems) {
    const name = text(raw.item_name, 100);
    const unit = money(raw.unit_price);
    let total = money(raw.item_total);
    const q = typeof raw.quantity === "number" && Number.isFinite(raw.quantity) && raw.quantity > 0 && raw.quantity <= 100_000 ? raw.quantity : null;
    if (!name) {
      skipped++;
      continue;
    }
    if (total === null && unit !== null) total = Math.round(unit * (q ?? 1));
    if (total === null) {
      skipped++;
      continue;
    }
    let quantity = q;
    if (quantity === null) {
      quantity = unit && unit > 0 && total % unit === 0 && total / unit > 0 ? total / unit : 1;
      qtyAssumed++;
    }
    items.push({ name, quantity, unitPrice: unit, total });
  }
  if (skipped) flag("items", `${skipped} line${skipped > 1 ? "s were" : " was"} unclear and left out. Add ${skipped > 1 ? "them" : "it"} if needed.`);
  if (qtyAssumed) flag("items", `Quantity wasn't read for ${qtyAssumed} item${qtyAssumed > 1 ? "s" : ""}; please check.`);

  // --- amounts
  const discount = money(ocr.discount);
  const itemsSum = items.reduce((a, i) => a + i.total, 0);
  let amount = money(ocr.total_amount);
  if (!amount) {
    amount = Math.max(0, itemsSum - (discount ?? 0)) || null;
    if (!amount) throw unreadable(); // no total and no items: nothing to review
    flag("total", "The total wasn't found, so the sum of the items is used. Check it against the receipt.");
  }

  // --- merchant, date, category, account
  const merchant = text(ocr.merchant_name, 60) || null;
  if (!merchant) flag("merchant", "The merchant name wasn't found. Please type it in.");
  const date = cleanDate(ocr.receipt_date);
  if (!date) flag("date", "The date wasn't found or looked wrong, so today is used. Please check it.");
  const category = guessCategory(merchant);
  if (!category) flag("category", "Choose a category.");
  const account = guessAccount(ocr.payment_method);
  if (!account) flag("account", "Choose the account you paid with.");

  // --- the reader's own doubts
  const review = isObj(ocr.review) ? ocr.review : {};
  if (Array.isArray(review.flags)) {
    for (const f of review.flags.filter(isObj).slice(0, 8)) {
      const name = text(f.field, 40);
      flag(fieldOf(name), readable(text(f.reason, 80)));
    }
  }

  const time = typeof ocr.receipt_time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(ocr.receipt_time) ? ocr.receipt_time : null;
  const today = new Date().toISOString().slice(0, 10);
  return {
    fields: {
      type: "expense",
      title: merchant ?? "Unknown merchant",
      note: "",
      amount,
      date: date ?? today,
      category: category ?? "other",
      account: account ?? "cash",
      status: "needs_review",
    },
    details: {
      address: text(ocr.merchant_address, 200) || null,
      time,
      number: text(ocr.receipt_number, 40) || null,
      subtotal: money(ocr.subtotal),
      tax: money(ocr.tax),
      discount,
      items,
    },
    flags,
  };
}
