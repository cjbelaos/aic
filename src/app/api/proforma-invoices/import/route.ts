import { isAdminUser, requireAuthenticatedSession } from "@/lib/auth/session";
import { importTracker } from "@/lib/proforma/import";
import { proformaError } from "@/lib/proforma/http";

export async function POST(request: Request) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  if (!isAdminUser(session)) return Response.json({ error: "Admin access required." }, { status: 403 });
  try {
    const { token } = await request.json();
    return Response.json(await importTracker(session.userId, token));
  } catch (error) { return proformaError(error); }
}
