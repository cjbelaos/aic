import { randomUUID } from "node:crypto";
import { currentActor, inTransaction, isPostgresBackend } from "@/lib/db/postgres";
import { withInventoryLock } from "@/lib/inventory/lock";
import { renameProformaItems } from "@/lib/proforma/service";
import { invalidateUsageCache } from "@/lib/productReplacement/service";
import { planRename, rowsHeldBack } from "./classify";
import {
  appendRenameAuditRows, appendRenameAuditStart, applyCellEdits, applySalesOrderRename, ensureRenameAuditTabs,
  finishRenameAudit, readRenameSnapshot, resyncSalesOrderTracker,
} from "./sheets";
import type { CellEdit, RenamePlan, RenameRequestRow, RenameResult } from "./types";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Reads current data and returns what would change. Writes nothing. */
export async function previewRename(rows: RenameRequestRow[]): Promise<RenamePlan> {
  const { snapshot } = await readRenameSnapshot();
  return planRename(snapshot, rows);
}

/**
 * Renames every `ok` row. The plan is rebuilt from fresh data (a client preview is never trusted).
 * Sheets has no transactions, so every write is audited right after it succeeds and a failure part-way is reported as
 * `partial`; re-running the same list finishes the job because renamed copies no longer match the old name.
 */
export async function applyRename(rows: RenameRequestRow[], actor: string): Promise<RenameResult> {
  // PostgreSQL: one transaction under the inventory lock (the audit rows and every step commit together),
  // and each step below runs in a savepoint so a failed step is reported as `partial` without undoing the others.
  return isPostgresBackend() ? withInventoryLock(() => applyRenameNow(rows, actor)) : applyRenameNow(rows, actor);
}

function step<T>(actor: string, work: () => Promise<T>): Promise<T> {
  return isPostgresBackend() ? inTransaction(currentActor() ?? actor, work) : work();
}

async function applyRenameNow(rows: RenameRequestRow[], actor: string): Promise<RenameResult> {
  const loaded = await readRenameSnapshot();
  const plan = planRename(loaded.snapshot, rows);
  const okRows = plan.rows.filter((r) => r.status === "ok");
  const nowIso = new Date().toISOString();
  const renameId = `REN-${nowIso.slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 8)}`;
  const failures: string[] = [];
  let renamed = 0;
  if (!okRows.length) return { renameId, status: "completed", renamed, rows: plan.rows, failures };

  await ensureRenameAuditTabs();
  await appendRenameAuditStart(renameId, actor, nowIso, okRows.length);
  const audit = (edits: readonly CellEdit[]) => appendRenameAuditRows(renameId, edits, new Date().toISOString());
  const failedDocuments = new Set<string>();
  const productRowOf = new Map(loaded.snapshot.products.map((p) => [p.productId, p.rowNumber]));
  try {
    // Documents first, the Products row last: a product whose documents failed keeps its old name,
    // so running the same list again finds the leftover copies and finishes the job.
    const documentEdits = plan.cellEdits.filter((e) => e.sheet !== "Products");
    const skippedEdits = await step(actor, async () => {
      const skipped = await applyCellEdits(documentEdits);
      await audit(documentEdits.filter((e) => !skipped.includes(e)));
      return skipped;
    });
    if (skippedEdits.length) failures.push(`${skippedEdits.length} document line(s) changed while renaming and were left as they are (${[...new Set(skippedEdits.map((e) => e.sheet))].join(", ")}).`);

    for (const edit of plan.salesOrderEdits) {
      const orderNo = loaded.salesOrders.find((o) => o.salesOrderId === edit.salesOrderId)?.salesOrderNo || edit.salesOrderId;
      try {
        await step(actor, async () => audit(await applySalesOrderRename(edit, loaded, actor, new Date().toISOString(), renameId)));
      } catch (error) {
        failedDocuments.add(edit.salesOrderId);
        failures.push(`Sales Order ${orderNo} not renamed: ${message(error)}`);
        continue;
      }
      try {
        await resyncSalesOrderTracker(edit.salesOrderId);
      } catch (error) {
        failures.push(`Sales Order ${orderNo} was renamed but the Sales Order Tracker was not updated: ${message(error)}. The tracker still shows the old name for this order.`);
      }
    }

    for (const edit of plan.proformaEdits) {
      try {
        await step(actor, async () => {
          const applied = await renameProformaItems(edit);
          await audit(applied.map((line) => ({ sheet: "ProformaInvoices", rowNumber: 0, column: `items:${line.salesOrderItemId}`, oldValue: line.oldName, newValue: line.newName })));
        });
      } catch (error) {
        failedDocuments.add(edit.proformaId);
        failures.push(`Proforma ${edit.proformaId} not renamed: ${message(error)}`);
      }
    }

    const held = rowsHeldBack(okRows, failedDocuments, skippedEdits);
    const ready = okRows.filter((r) => !held.includes(r));
    const productRows = new Set(ready.map((r) => productRowOf.get(r.productId)));
    const productEdits = plan.cellEdits.filter((e) => e.sheet === "Products" && productRows.has(e.rowNumber));
    const skippedProducts = await step(actor, async () => {
      const skipped = await applyCellEdits(productEdits);
      await audit(productEdits.filter((e) => !skipped.includes(e)));
      return skipped;
    });
    if (skippedProducts.length) failures.push(`${skippedProducts.length} product name(s) changed while renaming and were not overwritten.`);
    renamed = ready.length - skippedProducts.length;
    for (const heldRow of held) {
      failures.push(`${heldRow.row.code.trim()} keeps its old name until its failed documents are fixed; run the same list again.`);
    }
  } catch (error) {
    failures.push(message(error));
  } finally {
    invalidateUsageCache();
  }

  const status = failures.length ? "partial" : "completed";
  await finishRenameAudit(renameId, status, new Date().toISOString(), failures.join("; ")).catch(() => undefined);
  return { renameId, status, renamed, rows: plan.rows, failures };
}
