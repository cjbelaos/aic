import { NextResponse } from "next/server";
import { isAdminUser, requireAuthenticatedSession } from "@/lib/auth/session";
import { readProformas } from "@/lib/proforma/repository";
import { saveProforma } from "@/lib/proforma/service";
import { proformaError } from "@/lib/proforma/http";
import { runSaveRequest } from "@/lib/db/routeTransaction";
import { getUsers } from "@/lib/userSheets";
export async function GET(request: Request) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  try {
    const orderId = new URL(request.url).searchParams.get("salesOrderId");
    const invoices = await readProformas();
    const userNames = new Map((await getUsers().catch(() => [])).map(user => [user.userId, user.fullName?.trim()]));
    const named = invoices.map(invoice => ({
      ...invoice,
      createdByName: userNames.get(invoice.createdBy) || invoice.preparedBy || invoice.createdBy,
      updatedByName: userNames.get(invoice.updatedBy) || invoice.updatedBy,
    }));
    return NextResponse.json(orderId ? named.filter(invoice => invoice.salesOrderId === orderId) : named);
  } catch (error) { return proformaError(error); }
}
export async function POST(request: Request) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  return runSaveRequest(request, session.userId, "proforma.save", async () => {
    try { return NextResponse.json(await saveProforma(await request.json(), session, isAdminUser(session))); } catch (error) { return proformaError(error); }
  });
}
