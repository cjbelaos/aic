import { getServiceInvoices as getSalesInvoices } from "@/lib/salesInvoiceSheets";
import { syncInvoicesToTracker, type TrackerSyncReport, type TrackerTab } from "@/lib/serviceInvoiceTracker/sync";
import { cancelledSalesRowFromLastWritten, isInSalesScope, projectSalesTrackerRow } from "./projection.ts";

/** The Sales Invoice tab of the accounting tracker (same spreadsheet as the Service Invoice tab). */
export const SALES_TAB: TrackerTab = {
  label: "Sales Invoice",
  spreadsheetEnvs: ["SALES_INVOICE_TRACKER_SPREADSHEET_ID", "SERVICE_INVOICE_TRACKER_SPREADSHEET_ID"],
  sheetIdEnv: "SALES_INVOICE_TRACKER_SHEET_ID",
  defaultSheetId: 355757038,
  metaKind: "sales_invoice", dbTab: "SalesInvoices", dbLastColumn: "U",
  blankCustomerWhenCancelled: true,
  isInScope: isInSalesScope,
  project: input => projectSalesTrackerRow(input),
  cancelledFromLastWritten: cancelledSalesRowFromLastWritten,
  load: () => getSalesInvoices(),
};

/** Sync every in-scope Sales Invoice (or only the given numbers). Throws only when the tracker or app data cannot be read. */
export function syncSalesInvoicesToTracker(only?: string[]): Promise<TrackerSyncReport> {
  return syncInvoicesToTracker(SALES_TAB, only);
}

/** Auto-sync after a save. Never throws: failures are recorded on the invoice as trackerSync.status = "failed" or "needs_review". */
export async function syncSalesInvoiceToTracker(invoiceNo: string): Promise<void> {
  try { await syncSalesInvoicesToTracker([invoiceNo]); }
  catch (error) { console.error(`Sales Invoice ${invoiceNo} could not be copied to the accounting tracker:`, error); }
}
