import { NextResponse } from "next/server";
import { handle, readJson, requireUser } from "@/server/http";
import { mergeCategories, previewMerge } from "@/server/categories";

export const dynamic = "force-dynamic";

/** `{from, into, dryRun: true}` only describes what would happen. Without dryRun the merge is carried out. */
export const POST = handle(async (req) => {
  const user = await requireUser();
  const body = await readJson(req);
  // The browser sends its own local date so "this month" matches what the person sees.
  const today = typeof body.today === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.today) ? body.today : new Date().toISOString().slice(0, 10);
  const result = body.dryRun === true ? await previewMerge(user.id, body.from, body.into, today) : await mergeCategories(user.id, body.from, body.into, today);
  return NextResponse.json({ merge: result, applied: body.dryRun !== true });
});
