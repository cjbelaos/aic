import { NextResponse } from "next/server";
import { isPostgresBackend } from "@/lib/db/postgres";
import { isAdminUser, requireAuthenticatedSession } from "@/lib/auth/session";
import { syncSalesInvoicesToTracker } from "@/lib/salesInvoiceTracker/sync";

/** Admin catch-up: copy every Sales Invoice from 2313 onward to the accounting tracker. */
export async function POST() {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  if (!isAdminUser(session)) return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  if (isPostgresBackend()) return NextResponse.json({ error: "The accounting tracker is not updated from this staging app." }, { status: 409 });
  try {
    return NextResponse.json(await syncSalesInvoicesToTracker(), { status: 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not sync the accounting tracker.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
