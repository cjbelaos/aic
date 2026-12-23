import { NextResponse } from "next/server";
import {
  createOperationContext,
  createOrOpenReport,
  listReportsForActor,
} from "@/lib/serviceReports/service";
import { createSheetsServiceReportStore } from "@/lib/serviceReports/store";
import { createServiceReportDrive } from "@/lib/serviceReports/drive";
import {
  requireReportActor,
  serviceReportErrorResponse,
} from "@/lib/serviceReports/http-helpers";
import { parseCreateReportInput } from "@/lib/serviceReports/validation";
import { syncServiceInvoiceReportLink } from "@/lib/serviceInvoiceSheets";
import { isPostgresBackend } from "@/lib/db/postgres";
import { getCustomers } from "@/lib/companySheets";
import { getUsers } from "@/lib/userSheets";

let cachedContext: ReturnType<typeof createOperationContext> | undefined;

/** Lazy per-process context so missing Drive env fails per-request (503), not at import. */
export function reportContext() {
  if (!cachedContext) {
    cachedContext = createOperationContext(
      createSheetsServiceReportStore(),
      createServiceReportDrive(),
      // The PDF library loads only when a PDF is made, not on every cold start of these routes (Vercel CPU, Dec 2026).
      { pdfRenderer: async (...args) => (await import("@/lib/serviceReports/pdf")).renderServiceReportPdf(...args) },
    );
  }
  return cachedContext;
}

export async function GET() {
  const auth = await requireReportActor();
  if (auth.response) return auth.response;
  try {
    const rows = await listReportsForActor(reportContext(), auth.actor);
    return NextResponse.json({ success: true, rows }, { status: 200 });
  } catch (error) {
    return serviceReportErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const auth = await requireReportActor();
  if (auth.response) return auth.response;
  try {
    const body = await request.json();
    const input = parseCreateReportInput(body);
    let standalone: Parameters<typeof createOrOpenReport>[2]["standalone"];
    if (!input.invoiceNo) {
      const [customers, users] = await Promise.all([getCustomers(), getUsers()]);
      const customer = customers.find((item) => item.companyId === input.customerId);
      const technician = users.find((item) => item.userId === input.assignedTechnicianUserId);
      if (!customer || !technician) {
        return NextResponse.json({ success: false, message: "The selected customer or technician is no longer available." }, { status: 422 });
      }
      standalone = {
        customerId: customer.companyId,
        companyName: customer.companyName,
        address: customer.address,
        assignedTechnicianUserId: technician.userId,
        assignedTechnicianName: technician.fullName,
        reason: input.standaloneReason,
        reasonDetails: input.standaloneReasonDetails,
      };
    }
    const result = await createOrOpenReport(reportContext(), auth.actor, {
      commandId: input.commandId,
      invoiceNo: input.invoiceNo,
      reportType: input.reportType,
      standalone,
    });
    // Keep the ServiceInvoices Q:R link fresh (best-effort; never blocks the response).
    if (result.report.serviceInvoiceNo) {
      const link = syncServiceInvoiceReportLink(result.report.serviceInvoiceNo, result.report.serviceReportId, result.report.status).catch(() => {}); if (isPostgresBackend()) await link; 
    }
    return NextResponse.json(
      { success: true, report: result.report, invoice: result.invoice, reusedExisting: result.reusedExisting },
      { status: 201 },
    );
  } catch (error) {
    return serviceReportErrorResponse(error);
  }
}
