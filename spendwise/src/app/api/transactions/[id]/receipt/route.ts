import { NextResponse } from "next/server";
import { MAX_RECEIPT_BYTES, MAX_RECEIPT_MB } from "@/server/config";
import { ApiError, handle, requireUser } from "@/server/http";
import { deleteReceiptFile, readReceipt, saveReceipt } from "@/server/receipts";
import { clearReceipt, getReceiptFile, getTransaction, setReceipt } from "@/server/transactions";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

/** Upload (or replace) the receipt. Multipart form with a single `file` field. */
export const POST = handle<Ctx>(async (req, { params }) => {
  const user = await requireUser();
  const existing = await getReceiptFile(user.id, params.id); // also proves the transaction belongs to this user
  if (!existing) throw new ApiError(404, "Transaction not found.");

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
  if (!(file instanceof File)) throw new ApiError(400, "Choose a file to upload.");

  const saved = await saveReceipt(user.id, file); // validates size and real file type
  await setReceipt(user.id, params.id, saved);
  await deleteReceiptFile(user.id, existing.file); // drop the file it replaced
  return NextResponse.json({ transaction: await getTransaction(user.id, params.id) });
});

/** Only the owner can open a receipt, so these files are never public. */
export const GET = handle<Ctx>(async (req, { params }) => {
  const user = await requireUser();
  const row = await getReceiptFile(user.id, params.id);
  if (!row?.file) throw new ApiError(404, "No receipt on this transaction.");
  const found = await readReceipt(user.id, row.file);
  if (!found) throw new ApiError(404, "Receipt file not found.");
  const download = new URL(req.url).searchParams.get("download") === "1";
  // Stored name was cleaned on upload; encode it anyway so it can't break the header.
  const disposition = download ? `attachment; filename*=UTF-8''${encodeURIComponent(row.name ?? "receipt")}` : "inline";
  return new NextResponse(new Uint8Array(found.data), {
    headers: {
      "Content-Type": found.mime,
      "Content-Disposition": disposition,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
});

export const DELETE = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  const row = await getReceiptFile(user.id, params.id);
  if (!row) throw new ApiError(404, "Transaction not found.");
  await clearReceipt(user.id, params.id);
  await deleteReceiptFile(user.id, row.file);
  return NextResponse.json({ transaction: await getTransaction(user.id, params.id) });
});
