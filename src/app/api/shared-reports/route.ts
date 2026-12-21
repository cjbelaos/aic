import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { getExpenseScope } from "@/lib/expenseAnalytics/load";
import { shareDeps } from "@/lib/expenseAnalytics/sharing/runtime";
import { publicView } from "@/lib/expenseAnalytics/sharing/view";
import { createShare, ShareError } from "@/lib/expenseAnalytics/sharing/service";
import { parseShareSettings, type ShareMode } from "@/lib/expenseAnalytics/sharing/core";

const HEADERS = { "Cache-Control": "private, no-store" };
const MODES: ShareMode[] = ["SNAPSHOT", "LIVE", "EXECUTIVE"];
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: HEADERS });

/** GET /api/shared-reports — own links; Superadmin and executives see all. */
export async function GET() {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  const scope = await getExpenseScope(session);
  if (!scope) return fail("Forbidden.", 403);
  const rows = await shareDeps().repo.list(scope === "ALL" ? "ALL" : session.userId);
  return NextResponse.json({ links: rows.map(publicView) }, { headers: HEADERS });
}

/** POST /api/shared-reports { name, mode, settings, expiresAt? } — returns the link ONCE. */
export async function POST(request: NextRequest) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  const scope = await getExpenseScope(session);
  if (!scope) return fail("Forbidden.", 403);
  const body = (await request.json().catch(() => null)) as { name?: string; mode?: ShareMode; settings?: unknown; expiresAt?: string } | null;
  if (!body?.name || typeof body.name !== "string" || !body.mode || !MODES.includes(body.mode)) return fail("name and a valid mode are required.", 400);
  const settings = parseShareSettings(body.settings);
  if (!settings) return fail("The share settings are invalid.", 400);
  if (body.expiresAt !== undefined && typeof body.expiresAt !== "string") return fail("Invalid expiry.", 400);
  try {
    const { record, token } = await createShare(shareDeps(), { userId: session.userId, scope }, {
      name: body.name, mode: body.mode, settings, expiresAt: body.expiresAt,
    });
    return NextResponse.json({ link: publicView(record), url: `${request.nextUrl.origin}/share/${token}` }, { status: 201, headers: HEADERS });
  } catch (error) {
    if (error instanceof ShareError) return fail(error.message, 400);
    throw error;
  }
}
