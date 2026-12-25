import { NextResponse } from "next/server";
import { handle, requireUser } from "@/server/http";
import { deleteContribution } from "@/server/goals";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string; cid: string } };

/** Remove a saving that was added by mistake. Returns the updated goal. */
export const DELETE = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  return NextResponse.json({ goal: await deleteContribution(user.id, params.id, params.cid) });
});
