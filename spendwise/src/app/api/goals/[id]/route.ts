import { NextResponse } from "next/server";
import { ApiError, handle, readJson, requireUser } from "@/server/http";
import { deleteGoal, getGoal, listContributions, parseAmount, parseDeadline, parseName, updateGoal } from "@/server/goals";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

export const GET = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  const goal = await getGoal(user.id, params.id);
  if (!goal) throw new ApiError(404, "Goal not found.");
  return NextResponse.json({ goal, contributions: await listContributions(user.id, params.id) });
});

export const PATCH = handle<Ctx>(async (req, { params }) => {
  const user = await requireUser();
  const body = await readJson(req);
  const current = await getGoal(user.id, params.id);
  if (!current) throw new ApiError(404, "Goal not found.");
  const goal = await updateGoal(user.id, params.id, {
    name: "name" in body ? parseName(body.name) : current.name,
    target: "target" in body ? parseAmount(body.target, "target") : current.target,
    deadline: "deadline" in body ? parseDeadline(body.deadline, current.deadline) : current.deadline,
  });
  return NextResponse.json({ goal });
});

export const DELETE = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  await deleteGoal(user.id, params.id);
  return NextResponse.json({ ok: true });
});
