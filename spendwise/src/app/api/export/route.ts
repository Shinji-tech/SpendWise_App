import { ApiError, handle, requireUser } from "@/server/http";
import { blockedFor, record } from "@/server/rateLimit";
import { buildExport, parseRange } from "@/server/export";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const HOUR = 60 * 60 * 1000;

/** GET /api/export?from=YYYY-MM-DD&to=YYYY-MM-DD (either may be left out = no limit). Returns a ZIP of CSV files and receipt images. */
export const GET = handle(async (req) => {
  const user = await requireUser();
  const key = `export:${user.id}`;
  const wait = await blockedFor(key, 10);
  if (wait) throw new ApiError(429, `You've exported a lot just now. Try again in ${Math.ceil(wait / 60)} minute(s).`, undefined, { "Retry-After": String(wait) });
  const url = new URL(req.url);
  const range = parseRange(url.searchParams.get("from"), url.searchParams.get("to"));
  await record(key, HOUR);
  const today = new Date().toISOString().slice(0, 10);
  const { zip } = await buildExport(user.id, range, today);
  // Sent as a stream in small pieces: hosts such as Vercel limit a normal response to about 4.5 MB, but not a streamed one.
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= zip.length) return controller.close();
      controller.enqueue(zip.subarray(offset, offset + 64 * 1024));
      offset += 64 * 1024;
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="spendwise-export-${today}.zip"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
