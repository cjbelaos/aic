import { NextResponse, type NextRequest } from "next/server";
import { SHARE_HEADERS, unavailable } from "@/lib/expenseAnalytics/sharing/http";
import { shareDeps } from "@/lib/expenseAnalytics/sharing/runtime";
import { resolveShare } from "@/lib/expenseAnalytics/sharing/service";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** GET /api/shared-reports/<token>/report[?departments=1,2&from=&to=] — public, token-checked on every call. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const q = request.nextUrl.searchParams;
  const departments = (q.get("departments") ?? "").split(",").filter(Boolean).map(Number);
  const from = q.get("from"), to = q.get("to");
  if (departments.some((d) => !Number.isInteger(d)) || (from && !DATE.test(from)) || (to && !DATE.test(to)) || Boolean(from) !== Boolean(to)) return unavailable();
  const result = await resolveShare(shareDeps(), token, {
    departmentIds: departments.length ? departments : undefined,
    range: from && to ? { from, to } : undefined,
  });
  if (!result.ok) return unavailable();
  const s = result.record.settings;
  return NextResponse.json({
    name: result.record.name, mode: result.record.mode, model: result.model,
    settings: { grouping: s.grouping, excel: s.excel, pdf: s.pdf, print: s.print, receipts: s.receipts, allowPeriodChange: s.allowPeriodChange || result.record.mode === "EXECUTIVE", range: s.range, defaultRange: s.defaultRange },
  }, { headers: SHARE_HEADERS });
}
