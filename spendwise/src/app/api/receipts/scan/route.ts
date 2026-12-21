import { NextResponse } from "next/server";
import { MAX_RECEIPT_BYTES } from "@/server/config";
import { ApiError, handle, requireUser } from "@/server/http";
import { ocrHealth, runOcr, toSuggestion } from "@/server/ocr";
import { blockedFor, record } from "@/server/rateLimit";
import { sniff } from "@/server/receipts";

export const dynamic = "force-dynamic";
export const maxDuration = 130;

const HOUR = 60 * 60 * 1000;

/** Is the receipt reader running? Lets the Scan page warn before the user picks a photo. */
export const GET = handle(async () => {
  await requireUser();
  return NextResponse.json({ status: await ocrHealth() });
});

/**
 * Reads a receipt photo with the OCR service and returns suggested values.
 * Nothing is saved: the user reviews the values in the Add transaction drawer first.
 */
export const POST = handle(async (req) => {
  const user = await requireUser(); // the OCR service itself has no login, so only logged-in users may reach it

  const key = `scan:${user.id}`;
  const wait = blockedFor(key, 30);
  if (wait) throw new ApiError(429, "You've scanned a lot of receipts. Try again later.", undefined, { "Retry-After": String(wait) });

  if (!req.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
    throw new ApiError(415, "Send the receipt as a file upload.");
  }
  if (Number(req.headers.get("content-length") ?? 0) > MAX_RECEIPT_BYTES + 1024 * 1024) {
    throw new ApiError(413, "Receipts can be at most 10 MB.");
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new ApiError(400, "Couldn't read the upload.");
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new ApiError(400, "Choose a photo of the receipt.");
  if (file.size > MAX_RECEIPT_BYTES) throw new ApiError(413, "Receipts can be at most 10 MB.");

  const bytes = Buffer.from(await file.arrayBuffer());
  const type = sniff(bytes);
  if (!type || type.kind !== "image") throw new ApiError(400, "Scanning works with JPG, PNG or WEBP photos.");

  record(key, HOUR);
  const ocr = await runOcr(bytes, type.mime, `receipt.${type.ext}`); // our own file name, never the user's
  return NextResponse.json({ suggestion: toSuggestion(ocr) });
});
