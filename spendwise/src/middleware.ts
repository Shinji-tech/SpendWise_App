import { NextResponse, type NextRequest } from "next/server";

/**
 * First gate only: sends visitors with no session cookie to /login before any page renders.
 * It can't check the database (Edge runtime), so the real validation happens in the (app)
 * layout and in every API route. A fake cookie gets past here but is rejected there.
 */
export function middleware(req: NextRequest) {
  if (!req.cookies.get("sw_session")?.value) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard/:path*", "/transactions/:path*", "/scan-receipt/:path*", "/budgets/:path*", "/goals/:path*", "/analytics/:path*", "/advisor/:path*", "/accounts/:path*", "/settings/:path*"],
};
