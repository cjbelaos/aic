import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { isSuperAdmin } from "@/lib/auth/superAdmin";
import { getExpenseScope, loadReportInput } from "@/lib/expenseAnalytics/load";
import { buildReport } from "@/lib/expenseAnalytics/report";
import { parseReportParams } from "@/lib/expenseAnalytics/requestParams";
import { resolveSelection } from "@/lib/expenseAnalytics/exportSelection";
import { buildExportTables, effectiveFilterLines } from "@/lib/expenseAnalytics/exportTables";
import { renderXlsx } from "@/lib/expenseAnalytics/exportXlsx";
import { renderPdf } from "@/lib/expenseAnalytics/exportPdf";
import { manilaToday } from "@/lib/liquidation-returns";

const NO_STORE = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE });

/**
 * GET /api/reports/expense-analytics/export?format=xlsx|pdf&selection=current|complete|custom
 *   &view=summary|employee|fuel|misc|budget|audit&sections=GAS,TOLL&receiptLinks=0|1&inline=1&<report params>
 */
export async function GET(request: NextRequest) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  const scope = await getExpenseScope(session);
  if (!scope) return fail("Forbidden. You do not have access to Expense Analytics.", 403);

  const q = request.nextUrl.searchParams;
  const format = q.get("format");
  if (format !== "xlsx" && format !== "pdf") return fail("format must be xlsx or pdf.", 400);
  const sections = resolveSelection(q.get("selection") ?? "current", q.get("view") ?? "summary", (q.get("sections") ?? "").split(",").filter(Boolean));
  if (!sections) return fail("Invalid section selection.", 400);
  const today = manilaToday();
  const params = parseReportParams(q, today);
  if (!params.ok) return fail(params.error, 400);

  const model = buildReport({
    input: await loadReportInput(), scope, today, comparison: params.comparison, customRange: params.customRange,
    isSuperAdmin: isSuperAdmin(session), filters: params.filters,
  });
  const tables = buildExportTables(model, sections, { receiptLinks: q.get("receiptLinks") === "1" });
  const meta = {
    title: "Expense Analytics", generatedAt: model.generatedAt, filterLines: effectiveFilterLines(model),
    trend: model.groups.MONTH.map((n) => ({ label: n.label, centavos: n.centavos })),
  };
  const stamp = model.generatedAt.slice(0, 10);
  if (format === "xlsx") {
    const logo = fs.readFileSync(path.join(process.cwd(), "public", "logo.png"));
    const body = await renderXlsx(tables, { ...meta, logo });
    return new NextResponse(new Uint8Array(body), { headers: {
      ...NO_STORE,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="expense-analytics-${stamp}.xlsx"`,
    } });
  }
  const body = await renderPdf(tables, meta);
  return new NextResponse(new Uint8Array(body), { headers: {
    ...NO_STORE,
    "Content-Type": "application/pdf",
    "Content-Disposition": `${q.get("inline") === "1" ? "inline" : "attachment"}; filename="expense-analytics-${stamp}.pdf"`,
  } });
}
