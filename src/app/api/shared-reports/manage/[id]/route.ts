import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { getExpenseScope } from "@/lib/expenseAnalytics/load";
import { shareDeps } from "@/lib/expenseAnalytics/sharing/runtime";
import { extendShare, regenerateShare, revokeShare, ShareError } from "@/lib/expenseAnalytics/sharing/service";

const HEADERS = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: HEADERS });

/** PATCH /api/shared-reports/<id> { action: "regenerate" | "extend" | "revoke", expiresAt?: string | null } */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  const scope = await getExpenseScope(session);
  if (!scope) return fail("Forbidden.", 403);
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as { action?: string; expiresAt?: string | null } | null;
  const actor = { userId: session.userId, scope };
  const deps = shareDeps();
  try {
    if (body?.action === "revoke") { await revokeShare(deps, id, actor); return NextResponse.json({ ok: true }, { headers: HEADERS }); }
    if (body?.action === "extend") {
      if (body.expiresAt === undefined) return fail("expiresAt is required (null for no expiry).", 400);
      await extendShare(deps, id, actor, body.expiresAt);
      return NextResponse.json({ ok: true }, { headers: HEADERS });
    }
    if (body?.action === "regenerate") {
      const { token } = await regenerateShare(deps, id, actor);
      return NextResponse.json({ url: `${request.nextUrl.origin}/share/${token}` }, { headers: HEADERS });
    }
    return fail("Unknown action.", 400);
  } catch (error) {
    if (error instanceof ShareError) return fail(error.message, error.message === "Link not found." ? 404 : 400);
    throw error;
  }
}
