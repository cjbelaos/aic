import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { ACCOUNTING_HOME, isAllowedForAccounting } from "@/lib/auth/accountingAccess";
import { isViewOnlyUser, parseSessionToken, SESSION_COOKIE } from "@/lib/auth/session";

/**
 * Site-wide gate for non-production deployments (staging). When SITE_BASIC_AUTH
 * is set to "user:password", every request (pages, API routes, assets) needs
 * those HTTP Basic credentials before anything else runs, independent of the
 * application's own user accounts. Unset (production) it does nothing.
 */
function credentialsMatch(header: string | null, expected: string): boolean {
  if (!header?.startsWith("Basic ")) return false;
  const supplied = Buffer.from(Buffer.from(header.slice(6), "base64").toString("utf8"));
  const wanted = Buffer.from(expected);
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

const CRON_PATHS = ["/api/jobs/side-effects", "/api/jobs/mirror"];
/** Vercel cron calls the side-effects runner and the Sheets mirror with `Authorization: Bearer $CRON_SECRET`; only that GET may skip the gate. */
function isCronRequest(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.method !== "GET" || !CRON_PATHS.includes(request.nextUrl?.pathname ?? "")) return false;
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

/** Next internals and files with an extension (assets) are never part of the view-only rules. */
function isAssetPath(pathname: string): boolean {
  return pathname.startsWith("/_next") || /\.[^/]*$/.test(pathname);
}

/** Keeps the view-only role to its approved reads. Everyone else passes through. */
function viewOnlyGate(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (!pathname.startsWith("/api/") && isAssetPath(pathname)) return NextResponse.next();
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? parseSessionToken(token) : null;
  if (!session || !isViewOnlyUser(session)) return NextResponse.next();
  if (isAllowedForAccounting(request.method, pathname)) return NextResponse.next();
  if (request.method === "GET" && !pathname.startsWith("/api/")) {
    return NextResponse.redirect(new URL(ACCOUNTING_HOME, request.url));
  }
  return NextResponse.json({ error: "Your account is view only." }, { status: 403 });
}

export function proxy(request: NextRequest) {
  const expected = process.env.SITE_BASIC_AUTH;
  if (!expected || credentialsMatch(request.headers.get("authorization"), expected)) return viewOnlyGate(request);
  if (isCronRequest(request)) return NextResponse.next(); // the route checks the secret again
  return new NextResponse("Authentication required.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="AIC staging", charset="UTF-8"' },
  });
}
