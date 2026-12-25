import { NextResponse } from "next/server";
import { handle, readJson, requireUser } from "@/server/http";
import { createBudget, listBudgets, parseCategory, parseLimit } from "@/server/budgets";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const user = await requireUser();
  return NextResponse.json({ budgets: await listBudgets(user.id) });
});

export const POST = handle(async (req) => {
  const user = await requireUser();
  const body = await readJson(req);
  const budget = await createBudget(user.id, await parseCategory(user.id, body.category), parseLimit(body.limit));
  return NextResponse.json({ budget }, { status: 201 });
});
