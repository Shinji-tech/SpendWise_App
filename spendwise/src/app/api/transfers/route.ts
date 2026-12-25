import { NextResponse } from "next/server";
import { handle, readJson, requireUser } from "@/server/http";
import { createTransfer, parseTransferInput } from "@/server/accounts";

export const dynamic = "force-dynamic";

export const POST = handle(async (req) => {
  const user = await requireUser();
  const transfer = await createTransfer(user.id, await parseTransferInput(user.id, await readJson(req)));
  return NextResponse.json({ transfer }, { status: 201 });
});
