import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { resolveSelection } from "@/lib/expenseAnalytics/exportSelection";
import { buildExportTables, effectiveFilterLines } from "@/lib/expenseAnalytics/exportTables";
import { renderPdf } from "@/lib/expenseAnalytics/exportPdf";
import { renderXlsx } from "@/lib/expenseAnalytics/exportXlsx";
import { SHARE_HEADERS, unavailable } from "@/lib/expenseAnalytics/sharing/http";
import { shareDeps } from "@/lib/expenseAnalytics/sharing/runtime";
import { resolveShare } from "@/lib/expenseAnalytics/sharing/service";

/** GET /api/shared-reports/<token>/export?format=xlsx|pdf&selection=current|complete&view=summary|... */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const q = request.nextUrl.searchParams;
  const format = q.get("format");
  const selection = q.get("selection") ?? "current";
  if ((format !== "xlsx" && format !== "pdf") || (selection !== "current" && selection !== "complete")) return unavailable();
  const sections = resolveSelection(selection, q.get("view") ?? "summary", []);
  const result = await resolveShare(shareDeps(), token);
  if (!result.ok || !sections) return unavailable();
  const s = result.record.settings;
  if ((format === "xlsx" && !s.excel) || (format === "pdf" && !s.pdf)) return unavailable(); // direct requests obey the same switches as the buttons

  // Receipt links in a shared file point at the token-checked route, never at raw Drive URLs.
  const origin = request.nextUrl.origin;
  const withLinks = s.receipts && s.receiptLinks;
  const model = {
    ...result.model,
    receipts: result.model.receipts.map((r) => ({
      ...r, imageUrl: withLinks && r.imageUrl ? `${origin}/api/shared-reports/${encodeURIComponent(token)}/receipt/${encodeURIComponent(r.receiptItemId)}` : "",
    })),
  };
  const tables = buildExportTables(model, sections, { receiptLinks: withLinks });
  const meta = {
    title: `Expense Analytics · ${result.record.name}`, generatedAt: model.generatedAt, filterLines: effectiveFilterLines(model),
    trend: model.groups.MONTH.map((n) => ({ label: n.label, centavos: n.centavos })),
  };
  const stamp = model.generatedAt.slice(0, 10);
  if (format === "xlsx") {
    const logo = fs.readFileSync(path.join(process.cwd(), "public", "logo.png"));
    const body = await renderXlsx(tables, { ...meta, logo });
    return new NextResponse(new Uint8Array(body), { headers: { ...SHARE_HEADERS, "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="expense-analytics-${stamp}.xlsx"` } });
  }
  const body = await renderPdf(tables, meta);
  return new NextResponse(new Uint8Array(body), { headers: { ...SHARE_HEADERS, "Content-Type": "application/pdf", "Content-Disposition": `${q.get("inline") === "1" ? "inline" : "attachment"}; filename="expense-analytics-${stamp}.pdf"` } });
}
