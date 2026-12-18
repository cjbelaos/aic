import { NextResponse } from "next/server";
import { isAdminUser, requireAuthenticatedSession } from "@/lib/auth/session";
import { changeProforma, deleteDraftProforma, getProforma } from "@/lib/proforma/service";
import { proformaError } from "@/lib/proforma/http";
import { runSaveRequest } from "@/lib/db/routeTransaction";
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, context: Context) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  try { return NextResponse.json(await getProforma((await context.params).id)); } catch (error) { return proformaError(error); }
}
export async function PATCH(request: Request, context: Context) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  return runSaveRequest(request, session.userId, "proforma.change", async () => {
    try {
      const body = await request.json();
      return NextResponse.json(await changeProforma((await context.params).id, body.action, body.expectedVersion, session, body.notes, isAdminUser(session), body.salesOrderId));
    } catch (error) { return proformaError(error); }
  });
}
export async function DELETE(request: Request, context: Context) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  return runSaveRequest(request, session.userId, "proforma.delete", async () => {
    try {
      const body = await request.json();
      await deleteDraftProforma((await context.params).id, body.expectedVersion, isAdminUser(session));
      return NextResponse.json({ success: true });
    } catch (error) { return proformaError(error); }
  });
}
