/**
 * Small in-memory rate limiter (per server process).
 * Good enough for one server; with several servers, move the counters to Redis or the database.
 */
type Bucket = { count: number; resetAt: number };

const g = globalThis as unknown as { __spendwiseBuckets?: Map<string, Bucket> };
const buckets = (g.__spendwiseBuckets ??= new Map<string, Bucket>());

function live(key: string): Bucket | undefined {
  const b = buckets.get(key);
  if (b && b.resetAt <= Date.now()) {
    buckets.delete(key);
    return undefined;
  }
  return b;
}

/** Seconds until the key may try again, or 0 if it is still under the limit. */
export function blockedFor(key: string, limit: number): number {
  const b = live(key);
  return b && b.count >= limit ? Math.ceil((b.resetAt - Date.now()) / 1000) : 0;
}

/** Count one attempt. */
export function record(key: string, windowMs: number): void {
  const b = live(key);
  if (b) b.count += 1;
  else buckets.set(key, { count: 1, resetAt: Date.now() + windowMs });
  if (buckets.size > 5000) for (const k of buckets.keys()) live(k); // opportunistic cleanup
}

export function clear(key: string): void {
  buckets.delete(key);
}
