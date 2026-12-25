import { NextResponse } from "next/server";
import { ApiError, handle, readJson, requireUser } from "@/server/http";
import { deleteReceiptFile } from "@/server/receipts";
import { deleteTransaction, getTransaction, getTransactionWithDetails, updateTransaction } from "@/server/transactions";
import { parseDetails } from "@/server/details";
import { fail, validateTransaction } from "@/server/validation";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

const EDITABLE = ["type", "title", "note", "amount", "date", "category", "account", "status"] as const;

/** One transaction with its receipt details (items, tax, discount...). */
export const GET = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  const transaction = await getTransactionWithDetails(user.id, params.id);
  if (!transaction) throw new ApiError(404, "Transaction not found.");
  return NextResponse.json({ transaction });
});

export const PATCH = handle<Ctx>(async (req, { params }) => {
  const user = await requireUser();
  const current = await getTransaction(user.id, params.id);
  if (!current) throw new ApiError(404, "Transaction not found.");

  const body = await readJson(req);
  const merged: Record<string, unknown> = {
    type: current.type,
    title: current.title,
    note: current.note,
    amount: current.amount,
    date: current.date,
    category: current.category,
    account: current.account,
    status: current.status,
  };
  for (const key of EDITABLE) if (key in body) merged[key] = body[key]; // only known fields are accepted

  // A confirmed transaction can't go back to being a draft; drafts can only be confirmed.
  if (merged.status !== current.status && merged.status !== "confirmed") {
    fail({ status: "A transaction can only be confirmed, not turned back into a draft." });
  }

  const details = "details" in body ? parseDetails(body.details) : undefined; // replaces tax, discount and line items
  const updated = await updateTransaction(user.id, params.id, validateTransaction(merged), details);
  if (!updated) throw new ApiError(404, "Transaction not found.");
  return NextResponse.json({ transaction: await getTransactionWithDetails(user.id, params.id) ?? updated });
});

export const DELETE = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  const { deleted, receiptFile } = await deleteTransaction(user.id, params.id);
  if (!deleted) throw new ApiError(404, "Transaction not found.");
  await deleteReceiptFile(user.id, receiptFile);
  return NextResponse.json({ ok: true });
});
