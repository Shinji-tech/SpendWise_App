import { NextResponse } from "next/server";
import { ApiError, handle, readJson, requireUser } from "@/server/http";
import { deleteBudget, getBudget, parseLimit, updateBudgetLimit } from "@/server/budgets";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

export const GET = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  const budget = await getBudget(user.id, params.id);
  if (!budget) throw new ApiError(404, "Budget not found.");
  return NextResponse.json({ budget });
});

/** Only the limit can change. The category is what the budget *is*; to change it, delete and create again. */
export const PATCH = handle<Ctx>(async (req, { params }) => {
  const user = await requireUser();
  const body = await readJson(req);
  return NextResponse.json({ budget: await updateBudgetLimit(user.id, params.id, parseLimit(body.limit)) });
});

export const DELETE = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  await deleteBudget(user.id, params.id);
  return NextResponse.json({ ok: true });
});
