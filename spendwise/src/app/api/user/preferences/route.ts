import { NextResponse } from "next/server";
import { handle, readJson, requireUser } from "@/server/http";
import { CURRENCIES, getProfile, LANGUAGES, savePreferences } from "@/server/users";
import { fail } from "@/server/validation";

export const dynamic = "force-dynamic";

export const PATCH = handle(async (req) => {
  const user = await requireUser();
  const body = await readJson(req);
  const errors: Record<string, string> = {};
  if (!(CURRENCIES as readonly string[]).includes(body.currency as string)) errors.currency = "That currency isn't available yet.";
  if (!(LANGUAGES as readonly string[]).includes(body.language as string)) errors.language = "That language isn't available yet.";
  if (Object.keys(errors).length) fail(errors);
  await savePreferences(user.id, body.currency as string, body.language as string);
  return NextResponse.json({ profile: await getProfile(user.id) });
});
