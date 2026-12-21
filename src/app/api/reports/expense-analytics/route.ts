import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { isSuperAdmin } from "@/lib/auth/superAdmin";
import { getExpenseScope, listScopeDepartments, loadReportInput } from "@/lib/expenseAnalytics/load";
import { buildReport } from "@/lib/expenseAnalytics/report";
import { resolvePreset, type ComparisonMode } from "@/lib/expenseAnalytics/periods";
import { manilaToday } from "@/lib/liquidation-returns";
import type { DateBasis, SourceFilter } from "@/lib/expenseAnalytics/types";

const HEADERS = { "Cache-Control": "private, no-store" };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BASES: DateBasis[] = ["RECEIPT", "APPROVAL", "CREATION"];
const SOURCES: SourceFilter[] = ["ALL", "FTI", "OTHER"];
const COMPARISONS: ComparisonMode[] = ["PREVIOUS_PERIOD", "PREVIOUS_YEAR", "CUSTOM", "NONE"];
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: HEADERS });
const list = (v: string | null) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);

/** GET /api/reports/expense-analytics?from&to&basis&source&departments&employees&categories&search&comparison&compareFrom&compareTo */
export async function GET(request: NextRequest) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  const scope = await getExpenseScope(session);
  if (!scope) return fail("Forbidden. You do not have access to Expense Analytics.", 403);

  const q = request.nextUrl.searchParams;
  const today = manilaToday();
  const month = resolvePreset("THIS_MONTH", today);
  const from = q.get("from") ?? month.from, to = q.get("to") ?? month.to;
  const basis = (q.get("basis") ?? "RECEIPT") as DateBasis;
  const source = (q.get("source") ?? "ALL") as SourceFilter;
  const comparison = (q.get("comparison") ?? "PREVIOUS_PERIOD") as ComparisonMode;
  if (!DATE.test(from) || !DATE.test(to) || from > to) return fail("Valid from and to dates are required.", 400);
  if (!BASES.includes(basis) || !SOURCES.includes(source) || !COMPARISONS.includes(comparison)) return fail("Invalid basis, source or comparison.", 400);
  const departmentIds = list(q.get("departments")).map(Number);
  if (departmentIds.some((d) => !Number.isInteger(d))) return fail("Invalid departments.", 400);
  const cf = q.get("compareFrom"), ct = q.get("compareTo");
  if (comparison === "CUSTOM" && !(cf && ct && DATE.test(cf) && DATE.test(ct) && cf <= ct)) return fail("Custom comparison needs valid dates.", 400);

  const [input, departments] = await Promise.all([loadReportInput(), listScopeDepartments(scope)]);
  const model = buildReport({
    input, scope, today, comparison, isSuperAdmin: isSuperAdmin(session),
    customRange: cf && ct ? { from: cf, to: ct } : undefined,
    filters: {
      departmentIds, range: { from, to }, basis, source,
      employeeIds: list(q.get("employees")), categories: list(q.get("categories")), search: q.get("search") ?? "",
    },
  });
  return NextResponse.json({ model, departments, miscellaneous: input.misc }, { headers: HEADERS });
}
