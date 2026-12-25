import { NextResponse } from "next/server";
import { handle, readJson, requireUser } from "@/server/http";
import { createGoal, listGoals, parseAmount, parseDeadline, parseName } from "@/server/goals";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const user = await requireUser();
  return NextResponse.json({ goals: await listGoals(user.id) });
});

export const POST = handle(async (req) => {
  const user = await requireUser();
  const body = await readJson(req);
  const goal = await createGoal(user.id, parseName(body.name), parseAmount(body.target, "target"), parseDeadline(body.deadline));
  return NextResponse.json({ goal }, { status: 201 });
});
