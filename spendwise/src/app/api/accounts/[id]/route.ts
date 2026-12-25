import { NextResponse } from "next/server";
import { ApiError, handle, readJson, requireUser } from "@/server/http";
import { deleteAccount, getAccount, parseAccountInput, updateAccount } from "@/server/accounts";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

export const GET = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  const account = await getAccount(user.id, params.id);
  if (!account) throw new ApiError(404, "Account not found.");
  return NextResponse.json({ account });
});

export const PATCH = handle<Ctx>(async (req, { params }) => {
  const user = await requireUser();
  return NextResponse.json({ account: await updateAccount(user.id, params.id, parseAccountInput(await readJson(req))) });
});

export const DELETE = handle<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  await deleteAccount(user.id, params.id);
  return NextResponse.json({ ok: true });
});
