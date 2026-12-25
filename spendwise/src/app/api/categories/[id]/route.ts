import { NextResponse } from "next/server";
import { ApiError, handle, readJson, requireUser } from "@/server/http";
import { getCategory, parseCategoryEdit, updateCategory } from "@/server/categories";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

export const GET = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  const category = await getCategory(user.id, params.id);
  if (!category) throw new ApiError(404, "Category not found.");
  return NextResponse.json({ category });
});

/** Name and icon only. A category is removed by merging it into another one. */
export const PATCH = handle<Ctx>(async (req, { params }) => {
  const user = await requireUser();
  return NextResponse.json({ category: await updateCategory(user.id, params.id, parseCategoryEdit(await readJson(req))) });
});
