import { NextRequest, NextResponse } from "next/server";
import { isAdminUser, requireAuthenticatedSession } from "@/lib/auth/session";
import { isPostgresBackend } from "@/lib/db/postgres";
import { runPendingSideEffects, type SideEffectJob } from "@/lib/db/outbox";

/**
 * Runs pending Google side effects recorded by PostgreSQL saves (plan 2026-11-28 Task 8).
 * GET: Vercel cron with `Authorization: Bearer $CRON_SECRET`. POST: an admin, on demand.
 *
 * DR PDFs are uploaded by /api/deliveries/save-pdf, which the browser calls with the rendered file
 * and which clears the job. A job still pending here is a DR whose PDF was never saved; this runner
 * cannot render one, so it records why.
 */
async function uploadDrPdf(job: SideEffectJob): Promise<void> {
  void job;
  throw new Error("This DR PDF was never saved. Open the receipt and use Save to Drive.");
}

async function run() {
  if (!isPostgresBackend()) return NextResponse.json({ error: "Side-effect jobs exist only on the PostgreSQL backend." }, { status: 409 });
  const pdf = await runPendingSideEffects("dr.pdf", uploadDrPdf);
  return NextResponse.json({ "dr.pdf": pdf });
}

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return run();
}

export async function POST() {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  if (!isAdminUser(session)) return NextResponse.json({ error: "Forbidden. Admin access required." }, { status: 403 });
  return run();
}
