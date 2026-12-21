import { NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { getExpenseScope } from "@/lib/expenseAnalytics/load";

/** GET /api/reports/expense-analytics/access — client-side gate; the report route enforces the same rule. */
export async function GET() {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  return NextResponse.json({ canAccess: (await getExpenseScope(session)) !== null });
}
