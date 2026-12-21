import { NextResponse } from "next/server";
import { handle, requireUser } from "@/server/http";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const user = await requireUser();
  return NextResponse.json({ user });
});
