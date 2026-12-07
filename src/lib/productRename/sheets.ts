// Google Sheets I/O for bulk product rename: one snapshot read of every stored
// copy of a product name, cell writes, Sales Order command writes, tracker
// re-sync and the ProductRenames audit trail.

import { randomUUID } from "node:crypto";
import { isPostgresBackend, txQuery } from "@/lib/db/postgres";
import { getDatabaseSpreadsheetId, getSheetsClient } from "@/lib/googleSheets";
import { applyCellEditsPg, readTabRowsPg } from "@/lib/productReplacement/postgres";
import { parseDeliveryItemRow } from "@/lib/deliverySerials";
import { loadBalances } from "@/lib/inventory/service";
import { readProformas } from "@/lib/proforma/repository";
import { rowToItem } from "@/lib/purchaseRequests/rows";
import { payloadHash } from "@/lib/salesOrders/crypto-hash";
import { readSalesOrderDetailSnapshot, readSalesOrderListSnapshot, writeSalesOrderCommand } from "@/lib/salesOrders/repository";
import { syncSalesOrderToTracker } from "@/lib/salesOrders/trackerWriter";
import { isMissingSheetError } from "@/lib/sheets.utils";
import type { SalesOrder, SalesOrderHistory, SalesOrderItem } from "@/types/salesOrder";
import type { CellEdit, NameCopy, RenameProduct, RenameSnapshot, SalesOrderRenameEdit } from "./types";

const text = (value: unknown) => String(value ?? "").trim();

const RAW_RANGES = {
  products: "Products!A2:K",
  prItems: "PurchaseRequestItems!A2:X",
  drItems: "DeliveryReceiptItems!A2:L",
  quotationDetails: "QuotationDetails!A2:M",
  poItems: "PurchaseOrderItems!A2:I",
} as const;
type RawKey = keyof typeof RAW_RANGES;

const RAW_TABS: Record<RawKey, string> = {
  products: "Products", prItems: "PurchaseRequestItems", drItems: "DeliveryReceiptItems", quotationDetails: "QuotationDetails", poItems: "PurchaseOrderItems",
};

async function readRawTabs(): Promise<Record<RawKey, unknown[][]>> {
  if (isPostgresBackend()) {
    const keys = Object.keys(RAW_RANGES) as RawKey[];
    const tables = await Promise.all(keys.map((key) => readTabRowsPg(RAW_TABS[key])));
    return Object.fromEntries(keys.map((key, i) => [key, tables[i]])) as Record<RawKey, unknown[][]>;
  }
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const keys = Object.keys(RAW_RANGES) as RawKey[];
  const result = {} as Record<RawKey, unknown[][]>;
  try {
    const response = await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges: keys.map((k) => RAW_RANGES[k]) });
    keys.forEach((key, i) => { result[key] = response.data.valueRanges?.[i]?.values ?? []; });
    return result;
  } catch (error) {
    if (!isMissingSheetError(error)) throw error;
  }
  // A tab that was never set up fails the whole batch; read one by one instead.
  for (const key of keys) {
    try {
      result[key] = (await sheets.spreadsheets.values.get({ spreadsheetId, range: RAW_RANGES[key] })).data.values ?? [];
    } catch (error) {
      if (!isMissingSheetError(error)) throw error;
      result[key] = [];
    }
  }
  return result;
}

export interface LoadedRenameSnapshot {
  snapshot: RenameSnapshot;
  salesOrders: SalesOrder[];
  salesOrderItems: SalesOrderItem[];
}

/** Reads the products and every stored copy of a product name. */
export async function readRenameSnapshot(): Promise<LoadedRenameSnapshot> {
  const [raw, so, proformas, balances] = await Promise.all([
    readRawTabs(), readSalesOrderListSnapshot(), readProformas().catch((error) => { if (isMissingSheetError(error)) return []; throw error; }), loadBalances().then((r) => r.balances),
  ]);

  const onHand = new Map<string, number>();
  for (const balance of balances.values()) onHand.set(balance.productId, (onHand.get(balance.productId) ?? 0) + balance.onHand);

  const products: RenameProduct[] = [];
  raw.products.forEach((row, index) => {
    const productId = text(row[0]);
    const productCode = text(row[1]);
    if (!productId || !productCode) return;
    products.push({
      productId, productCode, productName: text(row[2]), rowNumber: index + 2,
      status: text(row[6]).toLowerCase() === "inactive" ? "inactive" : "active", onHand: onHand.get(productId) ?? 0,
    });
  });

  const copies: NameCopy[] = [];
  const add = (copy: NameCopy) => { if (copy.value.trim()) copies.push(copy); };

  raw.prItems.forEach((row, index) => {
    const item = rowToItem(row);
    if (!item.prItemId) return;
    add({
      kind: "purchaseRequestItem", sheet: "PurchaseRequestItems", rowNumber: index + 2, column: "F",
      productId: item.productId, productCode: item.productCodeSnapshot, value: item.productNameSnapshot,
      documentId: item.prId, documentNo: item.prId,
    });
  });
  raw.drItems.forEach((row, index) => {
    const { drNumber, status, item } = parseDeliveryItemRow(row);
    if (!drNumber || status === "deleted") return;
    add({
      kind: "deliveryItem", sheet: "DeliveryReceiptItems", rowNumber: index + 2, column: "E",
      productId: item.productId ?? "", productCode: item.productCode, value: item.description,
      documentId: String(drNumber), documentNo: `DR ${drNumber}`,
    });
  });
  raw.quotationDetails.forEach((row, index) => {
    if (!text(row[0])) return;
    add({
      kind: "quotationDetail", sheet: "QuotationDetails", rowNumber: index + 2, column: "D",
      productId: text(row[1]), productCode: text(row[2]), value: text(row[3]), documentId: text(row[0]), documentNo: text(row[0]),
    });
  });
  raw.poItems.forEach((row, index) => {
    if (!text(row[0])) return;
    add({
      kind: "purchaseOrderItem", sheet: "PurchaseOrderItems", rowNumber: index + 2, column: "E",
      productId: text(row[3]), productCode: "", value: text(row[4]), documentId: text(row[0]), documentNo: text(row[0]),
    });
  });

  const orderNo = new Map(so.orders.map((o) => [o.salesOrderId, o.salesOrderNo || o.salesOrderId]));
  const salesOrderVersions: Record<string, number> = {};
  for (const order of so.orders) salesOrderVersions[order.salesOrderId] = order.version;
  for (const item of so.items) {
    for (const [column, value] of [["ProductNameSnapshot", item.productNameSnapshot], ["Description", item.description]] as const) {
      add({
        kind: "salesOrderItem", sheet: "SalesOrderItems", rowNumber: 0, column, productId: item.productId,
        productCode: item.productCodeSnapshot, value: text(value), documentId: item.salesOrderId,
        documentNo: orderNo.get(item.salesOrderId) ?? item.salesOrderId, itemId: item.salesOrderItemId,
      });
    }
  }

  const soItemById = new Map(so.items.map((i) => [i.salesOrderItemId, i]));
  for (const invoice of proformas) {
    for (const line of invoice.items) {
      const linked = soItemById.get(line.salesOrderItemId);
      add({
        kind: "proformaItem", sheet: "ProformaInvoices", rowNumber: 0, column: "productName",
        productId: linked?.productId ?? "", productCode: linked?.productCodeSnapshot ?? "", value: text(line.productName),
        documentId: invoice.id, documentNo: invoice.invoiceNo || invoice.id, itemId: line.salesOrderItemId,
      });
    }
  }

  return { snapshot: { products, copies, salesOrderVersions }, salesOrders: so.orders, salesOrderItems: so.items };
}

/**
 * Writes each edit as plain text, but only where the cell still holds the old name: another user may have
 * saved a document (removing lines shifts rows) between the snapshot read and now. Returns the edits it skipped.
 */
export async function applyCellEdits(edits: readonly CellEdit[]): Promise<CellEdit[]> {
  if (!edits.length) return [];
  if (isPostgresBackend()) return applyCellEditsPg(edits, { skipChanged: true });
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const ranges = edits.map((e) => `${e.sheet}!${e.column}${e.rowNumber}`);
  const current = await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges });
  const safe: CellEdit[] = [];
  const skipped: CellEdit[] = [];
  edits.forEach((edit, i) => {
    const value = text(current.data.valueRanges?.[i]?.values?.[0]?.[0]);
    (value.replace(/\s+/g, " ").toUpperCase() === edit.oldValue.trim().replace(/\s+/g, " ").toUpperCase() ? safe : skipped).push(edit);
  });
  if (safe.length) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: { valueInputOption: "RAW", data: safe.map((e) => ({ range: `${e.sheet}!${e.column}${e.rowNumber}`, values: [[e.newValue]] })) },
    });
  }
  return skipped;
}

/** Renames the listed lines of one Sales Order through its versioned command writer (no status guard, so closed orders are renamed too). */
export async function applySalesOrderRename(
  edit: SalesOrderRenameEdit, loaded: LoadedRenameSnapshot, actor: string, nowIso: string, renameId: string,
): Promise<CellEdit[]> {
  const order = loaded.salesOrders.find((o) => o.salesOrderId === edit.salesOrderId);
  if (!order) throw new Error(`Sales Order ${edit.salesOrderId} was not found.`);
  const changes = new Map(edit.items.map((i) => [i.itemId, i]));
  const items = loaded.salesOrderItems.filter((i) => i.salesOrderId === order.salesOrderId && changes.has(i.salesOrderItemId));
  const updated = items.map((item) => {
    const change = changes.get(item.salesOrderItemId)!;
    return {
      ...item,
      productNameSnapshot: change.productNameSnapshot ?? item.productNameSnapshot,
      description: change.description ?? item.description,
      updatedAt: nowIso, updatedBy: actor,
    };
  });
  const commandId = randomUUID();
  const history: SalesOrderHistory[] = items.map((item) => ({
    eventId: randomUUID(), salesOrderId: order.salesOrderId, salesOrderItemId: item.salesOrderItemId,
    eventType: "PRODUCT_RENAMED", fromStatus: order.orderStatus, toStatus: order.orderStatus,
    changedFieldsJson: JSON.stringify({ productNameSnapshot: { from: item.productNameSnapshot, to: changes.get(item.salesOrderItemId)?.productNameSnapshot ?? item.productNameSnapshot } }),
    reason: `Product renamed (${renameId})`, commandId, actorUserId: actor, createdAt: nowIso,
  }));
  const payload = {
    salesOrderId: order.salesOrderId, receivedDate: order.receivedDate,
    order: { ...order, updatedAt: nowIso, updatedBy: actor }, items: updated, history, hadItems: true,
  };
  await writeSalesOrderCommand({
    commandId, commandType: "so.update", salesOrderId: order.salesOrderId, expectedVersion: edit.expectedVersion,
    actorUserId: actor, requestHash: payloadHash(payload), payload,
  });
  const audit: CellEdit[] = [];
  for (const item of items) {
    const change = changes.get(item.salesOrderItemId)!;
    if (change.productNameSnapshot !== undefined) audit.push({ sheet: "SalesOrderItems", rowNumber: 0, column: `ProductNameSnapshot:${item.salesOrderItemId}`, oldValue: item.productNameSnapshot, newValue: change.productNameSnapshot });
    if (change.description !== undefined) audit.push({ sheet: "SalesOrderItems", rowNumber: 0, column: `Description:${item.salesOrderItemId}`, oldValue: item.description, newValue: change.description });
  }
  return audit;
}

/** Re-projects one Sales Order onto the Sales Order Tracker after its lines were renamed. */
export async function resyncSalesOrderTracker(salesOrderId: string): Promise<void> {
  if (isPostgresBackend()) return; // the Sales Order Tracker is never written from PostgreSQL
  const detail = await readSalesOrderDetailSnapshot(salesOrderId);
  if (!detail.order) throw new Error(`Sales Order ${salesOrderId} was not found.`);
  await syncSalesOrderToTracker(detail.order, detail.items);
}

// ── Audit trail ──────────────────────────────────────────────

const AUDIT_TAB = "ProductRenames";
const AUDIT_ROWS_TAB = "ProductRenameRows";
const AUDIT_HEADERS = ["RenameId", "Actor", "StartedAt", "FinishedAt", "Status", "ProductCount", "Error"];
const AUDIT_ROWS_HEADERS = ["RenameId", "Sheet", "RowNumber", "Column", "OldValue", "NewValue", "AppliedAt"];

export async function ensureRenameAuditTabs(): Promise<void> {
  if (isPostgresBackend()) return; // the audit tables come from a migration
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties.title" });
  const titles = new Set((meta.data.sheets ?? []).map((s) => s.properties?.title));
  const missing = ([[AUDIT_TAB, AUDIT_HEADERS], [AUDIT_ROWS_TAB, AUDIT_ROWS_HEADERS]] as [string, string[]][]).filter(([title]) => !titles.has(title));
  if (!missing.length) return;
  await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: missing.map(([title]) => ({ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } })) } });
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: { valueInputOption: "RAW", data: missing.map(([title, headers]) => ({ range: `${title}!A1`, values: [headers] })) },
  });
}

export async function appendRenameAuditStart(renameId: string, actor: string, startedAt: string, productCount: number): Promise<void> {
  if (isPostgresBackend()) {
    await txQuery("insert into aic.product_renames (rename_id, actor, started_at, status, product_count) values ($1, $2, $3, 'running', $4)", [renameId, actor, startedAt, productCount]);
    return;
  }
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  await sheets.spreadsheets.values.append({
    spreadsheetId, range: `${AUDIT_TAB}!A:G`, valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
    requestBody: { values: [[renameId, actor, startedAt, "", "running", productCount, ""]] },
  });
}

export async function appendRenameAuditRows(renameId: string, edits: readonly CellEdit[], appliedAt: string): Promise<void> {
  if (!edits.length) return;
  if (isPostgresBackend()) {
    const [{ next }] = await txQuery<{ next: number }>("select coalesce(max(line_no), 0) + 1 as next from aic.product_rename_rows");
    for (const [i, e] of edits.entries()) {
      await txQuery(
        "insert into aic.product_rename_rows (line_no, rename_id, sheet_name, row_number, column_name, old_value, new_value, applied_at) values ($1, $2, $3, $4, $5, $6, $7, $8)",
        [Number(next) + i, renameId, e.sheet, e.rowNumber, e.column, e.oldValue, e.newValue, appliedAt],
      );
    }
    return;
  }
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  await sheets.spreadsheets.values.append({
    spreadsheetId, range: `${AUDIT_ROWS_TAB}!A:G`, valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
    requestBody: { values: edits.map((e) => [renameId, e.sheet, e.rowNumber, e.column, e.oldValue, e.newValue, appliedAt]) },
  });
}

export async function finishRenameAudit(renameId: string, status: "completed" | "partial", finishedAt: string, error = ""): Promise<void> {
  if (isPostgresBackend()) {
    await txQuery("update aic.product_renames set finished_at = $2, status = $3, error = nullif($4, '') where rename_id = $1", [renameId, finishedAt, status, error]);
    return;
  }
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const ids = (await sheets.spreadsheets.values.get({ spreadsheetId, range: `${AUDIT_TAB}!A2:A` })).data.values ?? [];
  const index = ids.findIndex((row) => text(row[0]) === renameId);
  if (index < 0) return;
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: "RAW",
      data: [
        { range: `${AUDIT_TAB}!D${index + 2}:E${index + 2}`, values: [[finishedAt, status]] },
        { range: `${AUDIT_TAB}!G${index + 2}`, values: [[error]] },
      ],
    },
  });
}
