import { NextResponse } from "next/server";
import { handle, readJson, requireUser } from "@/server/http";
import { createAccount, listAccounts, listTransfers, parseAccountInput } from "@/server/accounts";

export const dynamic = "force-dynamic";

/** Accounts and transfers together: the browser needs both to work out balances. */
export const GET = handle(async () => {
  const user = await requireUser();
  return NextResponse.json({ accounts: await listAccounts(user.id), transfers: await listTransfers(user.id) });
});

export const POST = handle(async (req) => {
  const user = await requireUser();
  const account = await createAccount(user.id, parseAccountInput(await readJson(req)));
  return NextResponse.json({ account }, { status: 201 });
});
