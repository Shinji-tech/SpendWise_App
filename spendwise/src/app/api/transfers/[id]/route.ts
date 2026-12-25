import { NextResponse } from "next/server";
import { handle, requireUser } from "@/server/http";
import { deleteTransfer } from "@/server/accounts";

export const dynamic = "force-dynamic";

export const DELETE = handle<{ params: { id: string } }>(async (_req, { params }) => {
  const user = await requireUser();
  await deleteTransfer(user.id, params.id);
  return NextResponse.json({ ok: true });
});
