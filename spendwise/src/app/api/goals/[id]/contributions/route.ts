import { NextResponse } from "next/server";
import { handle, readJson, requireUser } from "@/server/http";
import { addContribution, listContributions, parseAmount, parseContributionDate, parseNote } from "@/server/goals";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

export const GET = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  return NextResponse.json({ contributions: await listContributions(user.id, params.id) });
});

/** Add savings to a goal. Returns the updated goal. */
export const POST = handle<Ctx>(async (req, { params }) => {
  const user = await requireUser();
  const body = await readJson(req);
  const goal = await addContribution(user.id, params.id, parseAmount(body.amount, "amount"), parseContributionDate(body.date), parseNote(body.note));
  return NextResponse.json({ goal }, { status: 201 });
});
