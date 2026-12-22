import { ApiError, handle, requireUser } from "@/server/http";
import { blockedFor, record } from "@/server/rateLimit";
import { buildExport, parseRange } from "@/server/export";

export const dynamic = "force-dynamic";

const HOUR = 60 * 60 * 1000;

/** GET /api/export?from=YYYY-MM-DD&to=YYYY-MM-DD (either may be left out = no limit). Returns a ZIP of CSV files and receipt images. */
export const GET = handle(async (req) => {
  const user = await requireUser();
  const key = `export:${user.id}`;
  const wait = blockedFor(key, 10);
  if (wait) throw new ApiError(429, `You've exported a lot just now. Try again in ${Math.ceil(wait / 60)} minute(s).`, undefined, { "Retry-After": String(wait) });
  const url = new URL(req.url);
  const range = parseRange(url.searchParams.get("from"), url.searchParams.get("to"));
  record(key, HOUR);
  const today = new Date().toISOString().slice(0, 10);
  const { zip } = buildExport(user.id, range, today);
  return new Response(Buffer.from(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="spendwise-export-${today}.zip"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
