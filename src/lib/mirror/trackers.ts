import { withMirrorWrites } from "@/lib/googleSheets";
import { syncServiceInvoicesToTracker, type TrackerSyncReport } from "@/lib/serviceInvoiceTracker/sync";
import { syncSalesOrderToTracker } from "@/lib/salesOrders/trackerWriter";
import { readSalesOrderDetailSnapshot } from "@/lib/salesOrders/repository";
import { readProformas } from "@/lib/proforma/repository";
import { prepareProformaTrackerWrite } from "@/lib/proforma/tracker";

/**
 * Trackers are not one-table-per-tab, so the mirror reuses the code that already builds their rows
 * (and knows their formula columns). It runs that code inside the mirror's write window for the
 * documents that changed. Any failure throws, so the worker keeps the documents queued and retries.
 */
export interface TrackerChanges { serviceInvoices: string[]; salesOrders: string[]; proformas: string[] }
export interface TrackerMirrorResult { serviceInvoices: TrackerSyncReport | null; salesOrders: number; proformas: number }

export async function mirrorTrackers(changed: TrackerChanges): Promise<TrackerMirrorResult> {
  const result: TrackerMirrorResult = { serviceInvoices: null, salesOrders: 0, proformas: 0 };
  const failures: string[] = [];

  if (changed.serviceInvoices.length) {
    result.serviceInvoices = await withMirrorWrites(() => syncServiceInvoicesToTracker(changed.serviceInvoices));
    for (const item of result.serviceInvoices.results) if (item.outcome === "failed") failures.push(`Service Invoice ${item.invoiceNo}: ${item.reason ?? "failed"}`);
  }

  for (const id of changed.salesOrders) {
    const detail = await readSalesOrderDetailSnapshot(id);
    if (!detail.order) continue; // deleted: its tracker rows stay as the Sheets build left them
    const linkOf = (type: string) => detail.documents.find((document) => document.documentType === type)?.externalUrl || undefined;
    await withMirrorWrites(() => syncSalesOrderToTracker(detail.order!, detail.items, { quotation: linkOf("QUOTATION"), customerPO: linkOf("CUSTOMER_PO") }));
    result.salesOrders++;
  }

  if (changed.proformas.length) {
    const wanted = new Set(changed.proformas);
    for (const invoice of (await readProformas()).filter((candidate) => wanted.has(candidate.id))) {
      const write = await prepareProformaTrackerWrite(invoice, undefined, { overwrite: true });
      await withMirrorWrites(() => write.apply());
      result.proformas++;
    }
  }

  if (failures.length) throw new Error(failures.slice(0, 3).join("; "));
  return result;
}
