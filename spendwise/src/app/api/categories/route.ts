import { NextResponse } from "next/server";
import { handle, readJson, requireUser } from "@/server/http";
import { createCategory, listCategories, parseNewCategory } from "@/server/categories";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const user = await requireUser();
  return NextResponse.json({ categories: listCategories(user.id) });
});

export const POST = handle(async (req) => {
  const user = await requireUser();
  const category = createCategory(user.id, parseNewCategory(await readJson(req)));
  return NextResponse.json({ category }, { status: 201 });
});
