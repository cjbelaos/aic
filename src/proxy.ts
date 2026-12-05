import { NextResponse, type NextRequest } from "next/server";
import { ACCOUNTING_HOME, isAllowedForAccounting } from "@/lib/auth/accountingAccess";
import { isViewOnlyUser, parseSessionToken, SESSION_COOKIE } from "@/lib/auth/session";

/** Keeps the view-only role to its approved reads. Everyone else passes through. */
export function proxy(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? parseSessionToken(token) : null;
  if (!session || !isViewOnlyUser(session)) return NextResponse.next();

  const { pathname } = request.nextUrl;
  if (isAllowedForAccounting(request.method, pathname)) return NextResponse.next();

  if (request.method === "GET" && !pathname.startsWith("/api/")) {
    return NextResponse.redirect(new URL(ACCOUNTING_HOME, request.url));
  }
  return NextResponse.json({ error: "Your account is view only." }, { status: 403 });
}

// The first entry covers every API path, including ones with dots.
export const config = { matcher: ["/api/:path*", "/((?!api|_next|.*\\..*).*)"] };
