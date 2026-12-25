import { NextResponse } from "next/server";
import { getCurrentUser, type SessionUser } from "./session";

/** An error that is safe to show to the client. Anything else becomes a generic 500. */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public fields?: Record<string, string>,
    public headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export const json = <T>(data: T, init?: ResponseInit) => NextResponse.json(data, init);

type Handler<C> = (req: Request, ctx: C) => Promise<Response>;

/**
 * Wraps a route handler: blocks cross-site writes, and turns thrown ApiErrors into JSON.
 * Unexpected errors are logged on the server and never leak details to the browser.
 */
export function handle<C = unknown>(fn: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    try {
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) assertSameOrigin(req);
      return await fn(req, ctx);
    } catch (err) {
      if (err instanceof ApiError) {
        return NextResponse.json({ error: err.message, fields: err.fields }, { status: err.status, headers: err.headers });
      }
      // A unique index refused a duplicate (two requests racing to create the same thing).
      if (typeof err === "object" && err && (err as { code?: string }).code === "23505") {
        return NextResponse.json({ error: "That already exists." }, { status: 409 });
      }
      console.error(`[api] ${req.method} ${new URL(req.url).pathname} failed:`, err);
      return NextResponse.json({ error: "Something went wrong on our side. Please try again." }, { status: 500 });
    }
  };
}

/**
 * CSRF defence, on top of SameSite=Lax cookies: a browser always sends Origin on cross-site
 * writes, and it must match the host the request was addressed to.
 */
function assertSameOrigin(req: Request) {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const origin = req.headers.get("origin");
  if (origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      /* falls through to rejection */
    }
    if (originHost !== host) throw new ApiError(403, "Cross-site request blocked.");
  } else if (req.headers.get("sec-fetch-site") === "cross-site") {
    throw new ApiError(403, "Cross-site request blocked.");
  }
}

/** Reads a small JSON body. Rejects other content types and oversized bodies. */
export async function readJson(req: Request, maxBytes = 50_000): Promise<Record<string, unknown>> {
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    throw new ApiError(415, "Send the request as JSON.");
  }
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > maxBytes) throw new ApiError(413, "Request is too large.");
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError(400, "The request body isn't valid JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "Expected a JSON object.");
  return body as Record<string, unknown>;
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) throw new ApiError(401, "Please log in to continue.");
  return user;
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

export function isSecureRequest(req: Request): boolean {
  return new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
}
