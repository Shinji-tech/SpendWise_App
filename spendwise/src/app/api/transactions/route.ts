import { NextResponse } from "next/server";
import { handle, readJson, requireUser } from "@/server/http";
import { createTransaction, listTransactions } from "@/server/transactions";
import { parseDetails } from "@/server/details";
import { validateTransaction } from "@/server/validation";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const user = await requireUser();
  return NextResponse.json({ transactions: await listTransactions(user.id) });
});

export const POST = handle(async (req) => {
  const user = await requireUser();
  const body = await readJson(req);
  // New entries from the form are always confirmed. Drafts will come from receipt scanning on the server.
  const fields = validateTransaction({ ...body, status: "confirmed" });
  const transaction = await createTransaction(user.id, fields, parseDetails(body.details));
  return NextResponse.json({ transaction }, { status: 201 });
});
