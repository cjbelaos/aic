import { describeInvoice, normalizeInvoiceNo, toDateSerial, type ProjectionInput, type TrackerCell, type TrackerProjection } from "../serviceInvoiceTracker/projection.ts";
import { invoiceTotals } from "../serviceInvoiceDiscounts.ts";

/** First Sales Invoice number the accounting tracker sync may write. Earlier rows are the accountants' own. */
export const SALES_TRACKER_FIRST_INVOICE = 2313;

export interface SalesProjectionInput extends ProjectionInput { manualCategories?: readonly string[] }

const CANCELLED_STATUSES = new Set(["cancelled", "void", "deleted"]);

export function isInSalesScope(invoiceNo: string, status: string): boolean {
  if (status === "draft" || !/^\d+$/.test(String(invoiceNo).trim())) return false;
  return Number(invoiceNo) >= SALES_TRACKER_FIRST_INVOICE;
}

/** The tab holds one category per invoice. Priority: Project > Treatment Package > Supplies/Consumables > Parts. */
export function salesTrackerCategory(categories: readonly string[] | undefined): string {
  const has = (name: string) => !!categories?.includes(name);
  if (has("Project")) return "Project";
  if (has("Treatment Package")) return "Treatment Package";
  if (has("Supplies") || has("Consumables")) return "Supplies/ Consumables";
  if (has("Parts")) return "Parts";
  return "";
}

export function projectSalesTrackerRow(input: SalesProjectionInput): TrackerProjection {
  const category = salesTrackerCategory(input.manualCategories);
  if (CANCELLED_STATUSES.has(input.status)) return { a: category, b: "CANCELLED", c: "", e: "", h: "", j: "" };
  return {
    a: category,
    b: String(input.poNo ?? "").trim(),
    c: toDateSerial(input.date),
    e: input.companyName,
    h: describeInvoice(input),
    j: invoiceTotals({ items: input.items, discountAmount: input.discountAmount }).grandTotal,
  };
}

/** A deleted invoice is no longer readable, so its cancelled row is rebuilt from what was last written (A is kept). */
export function cancelledSalesRowFromLastWritten(lastWritten: readonly TrackerCell[]): TrackerProjection {
  return { a: String(lastWritten[0] ?? ""), b: "CANCELLED", c: "", e: "", h: "", j: "" };
}

export { normalizeInvoiceNo };
