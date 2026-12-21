import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { isSuperAdmin } from "@/lib/auth/superAdmin";
import { getExpenseScope, listScopeDepartments, loadReportInput } from "@/lib/expenseAnalytics/load";
import { buildReport } from "@/lib/expenseAnalytics/report";
import { parseReportParams } from "@/lib/expenseAnalytics/requestParams";
import { manilaToday } from "@/lib/liquidation-returns";

const HEADERS = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: HEADERS });

/** GET /api/reports/expense-analytics?from&to&basis&source&departments&employees&categories&search&comparison&compareFrom&compareTo */
export async function GET(request: NextRequest) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  const scope = await getExpenseScope(session);
  if (!scope) return fail("Forbidden. You do not have access to Expense Analytics.", 403);

  const today = manilaToday();
  const params = parseReportParams(request.nextUrl.searchParams, today);
  if (!params.ok) return fail(params.error, 400);

  const [input, departments] = await Promise.all([loadReportInput(), listScopeDepartments(scope)]);
  const model = buildReport({
    input, scope, today, comparison: params.comparison, customRange: params.customRange,
    isSuperAdmin: isSuperAdmin(session), filters: params.filters,
  });
  return NextResponse.json({ model, departments, miscellaneous: input.misc }, { headers: HEADERS });
}
