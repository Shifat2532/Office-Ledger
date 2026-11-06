import { NextResponse, type NextRequest } from "next/server";

// Lightweight gate: pages under the app area need a session cookie. The cookie is
// fully validated server-side in the (app) layout and every API route.
export function middleware(req: NextRequest) {
  if (!req.cookies.get("ol_session")?.value) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/dashboard/:path*", "/settings/:path*", "/ledger/:path*"] };
