import { NextResponse } from "next/server";
import { handle } from "@/server/http";
import { destroyCurrentSession } from "@/server/session";

export const dynamic = "force-dynamic";

export const POST = handle(async () => {
  await destroyCurrentSession(); // removes the row in the database, so a copied cookie stops working too
  return NextResponse.json({ ok: true });
});
