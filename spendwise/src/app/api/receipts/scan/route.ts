import { NextResponse } from "next/server";
import { MAX_RECEIPT_BYTES, MAX_RECEIPT_MB } from "@/server/config";
import { ApiError, handle, requireUser } from "@/server/http";
import { ocrHealth, runOcr, toDraft } from "@/server/ocr";
import { blockedFor, record } from "@/server/rateLimit";
import { deleteReceiptFile, saveReceipt, sniff } from "@/server/receipts";
import { accountExists, firstAccountId } from "@/server/accounts";
import { fallbackExpenseCategory, getCategory } from "@/server/categories";
import { createTransaction, getTransactionWithDetails, setReceipt, setReviewFlags } from "@/server/transactions";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const HOUR = 60 * 60 * 1000;

/** Is the receipt reader running? Lets the Scan page warn before the user picks a photo. */
export const GET = handle(async () => {
  await requireUser();
  return NextResponse.json({ status: await ocrHealth() });
});

/**
 * Reads a receipt photo with the OCR service and saves the result as a DRAFT transaction
 * ("needs review"): it keeps the photo, the line items and what the reader was unsure about,
 * and it is not counted in balances, budgets or analytics until the user confirms it.
 */
export const POST = handle(async (req) => {
  const user = await requireUser(); // the OCR service itself has no login, so only logged-in users may reach it

  const key = `scan:${user.id}`;
  const wait = await blockedFor(key, 30);
  if (wait) throw new ApiError(429, "You've scanned a lot of receipts. Try again later.", undefined, { "Retry-After": String(wait) });

  if (!req.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
    throw new ApiError(415, "Send the receipt as a file upload.");
  }
  if (Number(req.headers.get("content-length") ?? 0) > MAX_RECEIPT_BYTES + 1024 * 1024) {
    throw new ApiError(413, `Receipts can be at most ${MAX_RECEIPT_MB} MB.`);
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new ApiError(400, "Couldn't read the upload.");
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new ApiError(400, "Choose a photo of the receipt.");
  if (file.size > MAX_RECEIPT_BYTES) throw new ApiError(413, `Receipts can be at most ${MAX_RECEIPT_MB} MB.`);

  const bytes = Buffer.from(await file.arrayBuffer());
  const type = sniff(bytes);
  if (!type || type.kind !== "image") throw new ApiError(400, "Scanning works with JPG, PNG or WEBP photos.");

  await record(key, HOUR);
  const ocr = await runOcr(bytes, type.mime, `receipt.${type.ext}`); // our own file name, never the user's
  const draft = toDraft(ocr); // throws 422 if nothing usable was read: nothing is saved

  // "Cancel scan": if the browser gave up while we were waiting, don't create anything.
  if (req.signal.aborted) throw new ApiError(499, "Scan cancelled.");

  // The reader guesses Cash / MoMo / Vietcombank from the payment method. If that account isn't one of yours
  // (you renamed or deleted it), use your first account and ask you to check it.
  if (!await accountExists(user.id, draft.fields.account)) {
    const fallback = await firstAccountId(user.id);
    if (!fallback) throw new ApiError(400, "Add an account first, then scan the receipt.");
    draft.fields.account = fallback;
    if (!draft.flags.some((f) => f.field === "account")) draft.flags.push({ field: "account", message: "Choose the account you paid with." });
  }

  // Same for the category guess (Food & drinks, Transport, ...): if you merged it away, fall back and ask you to choose.
  if ((await getCategory(user.id, draft.fields.category))?.type !== "expense") {
    const fallback = await fallbackExpenseCategory(user.id);
    if (!fallback) throw new ApiError(400, "Add an expense category first, then scan the receipt.");
    draft.fields.category = fallback;
    if (!draft.flags.some((f) => f.field === "category")) draft.flags.push({ field: "category", message: "Choose a category." });
  }

  const saved = await saveReceipt(user.id, file);
  try {
    const t = await createTransaction(user.id, draft.fields, draft.details);
    await setReceipt(user.id, t.id, saved);
    await setReviewFlags(user.id, t.id, draft.flags);
    return NextResponse.json({ transaction: await getTransactionWithDetails(user.id, t.id) }, { status: 201 });
  } catch (err) {
    await deleteReceiptFile(user.id, saved.file); // don't leave an orphan photo behind
    throw err;
  }
});
