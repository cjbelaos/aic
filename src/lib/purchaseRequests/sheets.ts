import { getDatabaseSpreadsheetId, getSheetsClient } from "@/lib/googleSheets";
import { currentActor, inTransaction, isPostgresBackend, pgErrorCode, txQuery } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { isMissingSheetError, nextStableId } from "@/lib/sheets.utils";
import { itemToRow, prToRow, rowToItem, rowToLink, rowToPr } from "@/lib/purchaseRequests/rows";
import { replaceChildRowsInPlace } from "@/lib/sheetChildRows";
import type { PurchaseRequest, PurchaseRequestItem, PurchaseRequestLink } from "@/types/purchaseRequest";

// Sheets layer for Purchase Requests (database spreadsheet). Header row 1, data from row 2.
// Tabs are created by `npm run setup:purchase-requests -- --apply` (keep headers identical).

export const PR_SHEET = "PurchaseRequests";
export const PR_ITEMS_SHEET = "PurchaseRequestItems";
export const PR_LINKS_SHEET = "PurchaseRequestLinks";

export const PURCHASE_REQUEST_SHEET_HEADERS: Record<string, string[]> = {
  [PR_SHEET]: ["PrId", "PrNo", "Status", "SalesOrderId", "SalesOrderNo", "CustomerName", "QuotationNo", "DeliveryAddress", "RequestedByUserId", "RequestedByName", "RequestedDate", "NeededByDate", "Purpose", "CancelReason", "Version", "CreatedAt", "CreatedBy", "UpdatedAt", "UpdatedBy", "RequestType", "ContractId", "ContractNo"],
  [PR_ITEMS_SHEET]: ["PrItemId", "PrId", "LineNo", "ProductId", "ProductCode", "ProductName", "UnitId", "Unit", "Quantity", "SalesOrderItemId", "Remarks", "FromStockQty", "FromStockNote", "FromStockBy", "FromStockAt", "CancelledQty", "CancelReason", "CancelledBy", "CancelledAt", "CreatedAt", "CreatedBy", "UpdatedAt", "UpdatedBy", "ContractItemId"],
  [PR_LINKS_SHEET]: ["LinkId", "PoNumber", "PoItemNo", "PrId", "PrItemId", "Quantity", "CreatedAt", "CreatedBy"],
};

const PR_RANGE = `${PR_SHEET}!A2:V`;
const ITEMS_RANGE = `${PR_ITEMS_SHEET}!A2:X`;
const LINKS_RANGE = `${PR_LINKS_SHEET}!A2:H`;

const NOT_SET_UP = "Purchase request sheets are not set up. Run npm run setup:purchase-requests -- --apply.";
const text = (value: unknown) => String(value ?? "").trim();

async function client() {
  return { sheets: await getSheetsClient(), spreadsheetId: await getDatabaseSpreadsheetId() };
}

async function readRows(range: string): Promise<unknown[][]> {
  if (isPostgresBackend()) return sheetRowsForRange(range);
  const { sheets, spreadsheetId } = await client();
  try {
    return (await sheets.spreadsheets.values.get({ spreadsheetId, range })).data.values ?? [];
  } catch (error) {
    if (isMissingSheetError(error)) return [];
    throw error;
  }
}

async function guardWrite<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isMissingSheetError(error)) throw new Error(NOT_SET_UP);
    throw error;
  }
}

export async function readPurchaseRequestSnapshot(): Promise<{ prs: PurchaseRequest[]; items: PurchaseRequestItem[]; links: PurchaseRequestLink[] }> {
  if (isPostgresBackend()) {
    const values = [];
    for (const range of [PR_RANGE, ITEMS_RANGE, LINKS_RANGE]) values.push(await sheetRowsForRange(range));
    return {
      prs: values[0].map(rowToPr).filter((p) => p.prId),
      items: values[1].map(rowToItem).filter((i) => i.prItemId),
      links: values[2].map(rowToLink).filter((l) => l.linkId),
    };
  }
  const { sheets, spreadsheetId } = await client();
  let values: unknown[][][];
  try {
    const response = await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges: [PR_RANGE, ITEMS_RANGE, LINKS_RANGE] });
    values = [0, 1, 2].map((i) => response.data.valueRanges?.[i]?.values ?? []);
  } catch (error) {
    if (!isMissingSheetError(error)) throw error;
    values = [[], [], []];
  }
  return {
    prs: values[0].map(rowToPr).filter((p) => p.prId),
    items: values[1].map(rowToItem).filter((i) => i.prItemId),
    links: values[2].map(rowToLink).filter((l) => l.linkId),
  };
}

/** PO number → status (PurchaseOrders A = PO number, L = status). Light read for status derivation. */
export async function readPoStatusMap(): Promise<Map<string, string>> {
  const rows = await readRows("PurchaseOrders!A2:L");
  const map = new Map<string, string>();
  for (const row of rows) {
    const po = text(row[0]);
    if (po) map.set(po, text(row[11]).toLowerCase() || "created");
  }
  return map;
}

/** New stable ids for PR headers and items, continuing the existing sequence. */
export function allocateIds(prefix: "PR" | "PRI" | "PRL", existing: string[], count: number): string[] {
  const ids = [...existing];
  const out: string[] = [];
  for (let n = 0; n < count; n += 1) {
    const id = isPostgresBackend()
      ? `${prefix}-${String(ids.reduce((max, value) => {
          const match = new RegExp(`^${prefix}-(\\d+)(?:~r\\d+)?$`, "i").exec(value.trim());
          return match ? Math.max(max, Number(match[1])) : max;
        }, 0) + 1).padStart(6, "0")}`
      : nextStableId(prefix, ids);
    ids.push(id);
    out.push(id);
  }
  return out;
}

/** Inserts or updates a PR header by PrId. */
export async function savePurchaseRequestRow(pr: PurchaseRequest): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? pr.updatedBy, async () => {
      await upsertSheetRows(PR_SHEET, PURCHASE_REQUEST_SHEET_HEADERS[PR_SHEET], [prToRow(pr)]);
    });
    return;
  }
  const { sheets, spreadsheetId } = await client();
  const rows = await readRows(`${PR_SHEET}!A2:A`);
  const index = rows.findIndex((r) => text(r[0]) === pr.prId);
  await guardWrite(() => (index >= 0
    ? sheets.spreadsheets.values.update({ spreadsheetId, range: `${PR_SHEET}!A${index + 2}:V${index + 2}`, valueInputOption: "RAW", requestBody: { values: [prToRow(pr)] } })
    : sheets.spreadsheets.values.append({ spreadsheetId, range: `${PR_SHEET}!A:V`, valueInputOption: "RAW", insertDataOption: "INSERT_ROWS", requestBody: { values: [prToRow(pr)] } })));
}

/** Replaces all item rows of one PR. */
export async function replacePurchaseRequestItems(prId: string, items: PurchaseRequestItem[]): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? items[0]?.updatedBy ?? "system:purchase-requests", async () => {
      const ids = items.map((item) => item.prItemId);
      try {
        await txQuery("delete from aic.purchase_request_items where pr_id = $1 and not (pr_item_id = any($2::text[]))", [prId, ids]);
      } catch (error) {
        if (pgErrorCode(error) === "23503") throw new Error("Purchase request item is in use and can't be replaced.");
        throw error;
      }
      if (items.length) await upsertSheetRows(PR_ITEMS_SHEET, PURCHASE_REQUEST_SHEET_HEADERS[PR_ITEMS_SHEET], items.map(itemToRow));
    });
    return;
  }
  const { sheets, spreadsheetId } = await client();
  const rows = await readRows(`${PR_ITEMS_SHEET}!A2:B`);
  const existingRows = rows.map((r, i) => ({ row: r, rowNumber: i + 2 })).filter(({ row }) => text(row[1]) === prId);
  await guardWrite(() => replaceChildRowsInPlace({ sheets, spreadsheetId, sheetName: PR_ITEMS_SHEET, columnCount: 24, existingRows, values: items.map(itemToRow), valueInputOption: "RAW" }));
}

/** Updates a single item row in place by PrItemId. */
export async function updatePurchaseRequestItemRow(item: PurchaseRequestItem): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? item.updatedBy, async () => {
      const [existing] = await txQuery("select pr_item_id from aic.purchase_request_items where pr_item_id = $1", [item.prItemId]);
      if (!existing) throw Object.assign(new Error(`Purchase request line "${item.prItemId}" was not found.`), { status: 404 });
      await upsertSheetRows(PR_ITEMS_SHEET, PURCHASE_REQUEST_SHEET_HEADERS[PR_ITEMS_SHEET], [itemToRow(item)]);
    });
    return;
  }
  const { sheets, spreadsheetId } = await client();
  const rows = await readRows(`${PR_ITEMS_SHEET}!A2:A`);
  const index = rows.findIndex((r) => text(r[0]) === item.prItemId);
  if (index < 0) throw Object.assign(new Error(`Purchase request line "${item.prItemId}" was not found.`), { status: 404 });
  await guardWrite(() => sheets.spreadsheets.values.update({ spreadsheetId, range: `${PR_ITEMS_SHEET}!A${index + 2}:X${index + 2}`, valueInputOption: "RAW", requestBody: { values: [itemToRow(item)] } }));
}

/** Replaces every link row of one PO. */
export async function replaceLinksForPurchaseOrder(poNumber: string, links: Omit<PurchaseRequestLink, "linkId">[]): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? links[0]?.createdBy ?? "system:purchase-requests", async () => {
      await txQuery("select pg_advisory_xact_lock(hashtext('aic:purchase-request-links'))");
      const existing = await txQuery<{ link_id: string }>(
        "select link_id from aic.purchase_request_links where po_number = $1 order by source_row nulls last, link_id", [poNumber],
      );
      if (!existing.length && !links.length) return;
      const keptIds = existing.slice(0, links.length).map((row) => row.link_id);
      const allIds = await txQuery<{ link_id: string }>("select link_id from aic.purchase_request_links");
      const ids = [...keptIds, ...allocateIds("PRL", allIds.map((row) => row.link_id), links.length - keptIds.length)];
      await txQuery("delete from aic.purchase_request_links where po_number = $1 and not (link_id = any($2::text[]))", [poNumber, ids]);
      if (links.length) await upsertSheetRows(PR_LINKS_SHEET, PURCHASE_REQUEST_SHEET_HEADERS[PR_LINKS_SHEET],
        links.map((link, index) => [ids[index], link.poNumber, link.poItemNo, link.prId, link.prItemId, link.quantity, link.createdAt, link.createdBy]));
    });
    return;
  }
  const { sheets, spreadsheetId } = await client();
  const rows = await readRows(`${PR_LINKS_SHEET}!A2:B`);
  const existingRows = rows.map((r, i) => ({ row: r, rowNumber: i + 2 })).filter(({ row }) => text(row[1]) === poNumber);
  if (!existingRows.length && !links.length) return;
  // Rows being overwritten keep their ids; only extra rows need new ones.
  const keptIds = existingRows.slice(0, links.length).map(({ row }) => text(row[0]));
  const newIds = allocateIds("PRL", rows.map((r) => text(r[0])), Math.max(0, links.length - keptIds.length));
  const ids = [...keptIds, ...newIds];
  const values = links.map((l, i) => [ids[i], l.poNumber, l.poItemNo, l.prId, l.prItemId, l.quantity, l.createdAt, l.createdBy]);
  await guardWrite(() => replaceChildRowsInPlace({ sheets, spreadsheetId, sheetName: PR_LINKS_SHEET, columnCount: 8, existingRows, values, valueInputOption: "RAW" }));
}

/** Repoints a draft PO's links to its final number. */
export async function renameLinksPurchaseOrder(fromPoNumber: string, toPoNumber: string): Promise<void> {
  if (fromPoNumber === toPoNumber) return;
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? "system:purchase-requests", async () => {
      await txQuery("update aic.purchase_request_links set po_number = $2 where po_number = $1", [fromPoNumber, toPoNumber]);
    });
    return;
  }
  const { sheets, spreadsheetId } = await client();
  const rows = await readRows(`${PR_LINKS_SHEET}!A2:B`);
  const targets = rows.map((r, i) => ({ value: text(r[1]), rowNumber: i + 2 })).filter((r) => r.value === fromPoNumber);
  if (!targets.length) return;
  await guardWrite(() => sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data: targets.map(({ rowNumber }) => ({ range: `${PR_LINKS_SHEET}!B${rowNumber}`, values: [[toPoNumber]] })) } }));
}
