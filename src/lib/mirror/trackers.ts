import { dbQuery, inTransaction, txQuery } from "@/lib/db/postgres";
import { withMirrorWrites } from "@/lib/googleSheets";
import { syncServiceInvoicesToTracker, type TrackerSyncReport } from "@/lib/serviceInvoiceTracker/sync";
import { syncSalesInvoicesToTracker } from "@/lib/salesInvoiceTracker/sync";
import { syncSalesOrderToTracker } from "@/lib/salesOrders/trackerWriter";
import { readSalesOrderDetailSnapshot } from "@/lib/salesOrders/repository";
import { readProformas } from "@/lib/proforma/repository";
import { prepareProformaTrackerWrite } from "@/lib/proforma/tracker";

/**
 * Trackers are not one-table-per-tab, so the mirror reuses the code that already builds their rows
 * (and knows their formula columns). It runs that code inside the mirror's write window for the
 * documents that changed. One document failing never stops the others: each failure is reported with its
 * key so the worker keeps only that document queued (final review C2).
 */
export interface TrackerChanges { serviceInvoices: string[]; salesInvoices: string[]; salesOrders: string[]; proformas: string[] }
export interface TrackerFailure { kind: keyof TrackerChanges; key: string; error: string }
/** A document the tracker writer refused on purpose (a row typed or changed by hand): not a failure, so it is not retried. */
export interface TrackerLeftAlone { kind: keyof TrackerChanges; key: string; reason: string }
export interface TrackerMirrorResult { serviceInvoices: TrackerSyncReport | null; salesInvoices: TrackerSyncReport | null; salesOrders: number; proformas: number; failed: TrackerFailure[]; leftAlone: TrackerLeftAlone[] }
/** The message prepareProformaTrackerWrite throws for a row it must not overwrite. */
const LEFT_ALONE = /already in use or was changed on the source tracker/;
const messageOf = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 300);
const PROFORMA_META = "proforma";

export async function mirrorTrackers(changed: TrackerChanges): Promise<TrackerMirrorResult> {
  const result: TrackerMirrorResult = { serviceInvoices: null, salesInvoices: null, salesOrders: 0, proformas: 0, failed: [], leftAlone: [] };

  if (changed.serviceInvoices.length) {
    try {
      result.serviceInvoices = await withMirrorWrites(() => syncServiceInvoicesToTracker(changed.serviceInvoices));
      for (const item of result.serviceInvoices.results) {
        if (item.outcome === "failed") result.failed.push({ kind: "serviceInvoices", key: item.invoiceNo, error: item.reason ?? "failed" });
      }
    } catch (error) {
      for (const key of changed.serviceInvoices) result.failed.push({ kind: "serviceInvoices", key, error: messageOf(error) });
    }
  }

  if (changed.salesInvoices.length) {
    try {
      result.salesInvoices = await withMirrorWrites(() => syncSalesInvoicesToTracker(changed.salesInvoices));
      for (const item of result.salesInvoices.results) {
        if (item.outcome === "failed") result.failed.push({ kind: "salesInvoices", key: item.invoiceNo, error: item.reason ?? "failed" });
      }
    } catch (error) {
      for (const key of changed.salesInvoices) result.failed.push({ kind: "salesInvoices", key, error: messageOf(error) });
    }
  }

  for (const id of changed.salesOrders) {
    try {
      const detail = await readSalesOrderDetailSnapshot(id);
      if (!detail.order) continue; // deleted: its tracker rows stay as the Sheets build left them
      const linkOf = (type: string) => detail.documents.find((document) => document.documentType === type)?.externalUrl || undefined;
      await withMirrorWrites(() => syncSalesOrderToTracker(detail.order!, detail.items, { quotation: linkOf("QUOTATION"), customerPO: linkOf("CUSTOMER_PO") }));
      result.salesOrders++;
    } catch (error) {
      result.failed.push({ kind: "salesOrders", key: id, error: messageOf(error) });
    }
  }

  if (changed.proformas.length) {
    const wanted = new Set(changed.proformas);
    let invoices: Awaited<ReturnType<typeof readProformas>> = [];
    try { invoices = (await readProformas()).filter((candidate) => wanted.has(candidate.id)); }
    catch (error) { for (const key of changed.proformas) result.failed.push({ kind: "proformas", key, error: messageOf(error) }); }
    for (const invoice of invoices) {
      try {
        const [last] = await dbQuery<{ meta: { values?: unknown[] } }>("select meta from aic.mirror_tracker_meta where kind = $1 and key = $2", [PROFORMA_META, invoice.id]);
        const write = await prepareProformaTrackerWrite(invoice, undefined, { lastWritten: last?.meta?.values });
        await withMirrorWrites(() => write.apply());
        await inTransaction("system:mirror", () => txQuery(
          "insert into aic.mirror_tracker_meta (kind, key, meta) values ($1, $2, $3::jsonb) on conflict (kind, key) do update set meta = excluded.meta",
          [PROFORMA_META, invoice.id, JSON.stringify({ values: write.values, syncedAt: new Date().toISOString() })]));
        result.proformas++;
      } catch (error) {
        // A hand-typed row stays as it is (9 of the 25 proformas, found in the rehearsal); retrying it would only keep the queue in backoff.
        if (LEFT_ALONE.test(messageOf(error))) result.leftAlone.push({ kind: "proformas", key: invoice.id, reason: messageOf(error) });
        else result.failed.push({ kind: "proformas", key: invoice.id, error: messageOf(error) });
      }
    }
  }

  return result;
}
