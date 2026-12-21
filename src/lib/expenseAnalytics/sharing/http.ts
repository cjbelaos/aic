import { NextResponse } from "next/server";

/** Public share responses: private, never indexed, no referrer (the token is in the URL). */
export const SHARE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
} as const;

/** Unknown, revoked, expired and out-of-scope all answer identically. */
export function unavailable() {
  return NextResponse.json({ error: "Link unavailable." }, { status: 404, headers: SHARE_HEADERS });
}

/** Drive file id from a webViewLink (`/file/d/<id>/view`) or an `?id=` link; null when not a Drive link. */
export function driveFileId(url: string): string | null {
  const m = url.match(/\/d\/([\w-]{10,})/) ?? url.match(/[?&]id=([\w-]{10,})/);
  return m ? m[1] : null;
}
