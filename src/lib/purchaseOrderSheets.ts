import {
  getSheetsClient,
  getDatabaseSpreadsheetId,
  getAccessTokenForFetch,
} from "@/lib/googleSheets";
import { getCompanies } from "@/lib/companySheets";
import {
  CreatePurchaseOrderPayload,
  PurchaseOrderResponse,
  PurchaseOrderSummary,
  PurchaseOrderItem,
  POStatusEntry,
} from "@/types/purchaseOrder";
import { getPurchaseOrderItems, renamePurchaseOrderItemReferences, replacePurchaseOrderItems } from "@/lib/transactionItemSheets";
import { getSupplierProducts } from "@/lib/supplierProductSheets";
import { getProducts } from "@/lib/productSheets";
import { withInventoryLock } from "@/lib/inventory/lock";
import { buildLinkRows, derivePoPrNumbers, validatePoLinks } from "@/lib/purchaseRequests/domain";
import { readPoStatusMap, readPurchaseRequestSnapshot, renameLinksPurchaseOrder, replaceLinksForPurchaseOrder } from "@/lib/purchaseRequests/sheets";
import type { PurchaseRequestLink } from "@/types/purchaseRequest";
import { currentActor, inTransaction, isPostgresBackend, pgErrorCode, txQuery } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { parseSheetNumber } from "@/lib/sheets.utils";

const hasPrLinks = (items?: PurchaseOrderItem[]) => !!items?.some((item) => item.prLinks?.length);

export async function readPurchaseOrderItems(): Promise<Map<string, PurchaseOrderItem[]>> {
  if (!isPostgresBackend()) return getPurchaseOrderItems();
  // The canonical item helper is protected and still uses Sheets for PO items.
  const rows = await sheetRowsForRange("PurchaseOrderItems!A2:I");
  const result = new Map<string, PurchaseOrderItem[]>();
  for (const row of rows) {
    const po = String(row[0] ?? "").trim();
    if (!po) continue;
    const item: PurchaseOrderItem = {
      purchaseOrderId: po, itemNo: Number(row[1]) || 0,
      supplierProductId: String(row[2] ?? "") || undefined,
      productId: String(row[3] ?? "") || undefined,
      description: String(row[4] ?? ""), quantity: Number(row[5]) || 0,
      unit: String(row[6] ?? ""), pricePerUnit: parseSheetNumber(row[7]),
      totalAmount: parseSheetNumber(row[8]),
    };
    result.set(po, [...(result.get(po) ?? []), item]);
  }
  return result;
}

/**
 * Validates a PO's PR links against every other PO and returns the link rows to write
 * plus the derived PR# text. `currentPoNumber` is the PO's number before this save
 * (its own existing links are not counted as competing claims).
 */
async function preparePrLinks(currentPoNumber: string, targetPoNumber: string, items: PurchaseOrderItem[], userId: string): Promise<{ rows: Omit<PurchaseRequestLink, "linkId">[]; prNumbers: string }> {
  if (!hasPrLinks(items)) return { rows: [], prNumbers: "" };
  const [snap, poStatus] = await Promise.all([readPurchaseRequestSnapshot(), readPoStatusMap()]);
  const errors = validatePoLinks({
    poNumber: currentPoNumber,
    items: items.map((item, index) => ({ itemNo: index + 1, productId: item.productId, quantity: item.quantity, prLinks: item.prLinks })),
    prItems: snap.items, prs: snap.prs, allLinks: snap.links, poStatus,
  });
  if (errors.length) throw new Error(errors.join(" "));
  const rows = buildLinkRows(targetPoNumber, items, snap.items, userId, new Date().toISOString());
  const prNoById = new Map(snap.prs.map((pr) => [pr.prId, pr.prNo]));
  return { rows, prNumbers: derivePoPrNumbers(targetPoNumber, rows.map((row) => ({ ...row, linkId: "" })), prNoById) };
}

async function validateCatalogItemsForSupplier(items: PurchaseOrderItem[], supplierId: string): Promise<void> {
  const catalogItems = items.filter((item) => item.supplierProductId);
  if (!catalogItems.length) return;
  const [offerings, products] = await Promise.all([getSupplierProducts({ supplierId, status: "active" }), getProducts()]);
  for (const item of catalogItems) {
    const offering = offerings.find((entry) => entry.supplierProductId === item.supplierProductId);
    if (!offering) throw new Error(`Supplier product "${item.supplierProductId}" is not active for supplier "${supplierId}".`);
    const product = products.find((entry) => entry.productId === offering.productId);
    if (product && product.status !== "active") throw new Error(`Product "${product.productCode}" is inactive and cannot be added to a purchase order.`);
    if (item.productId && item.productId !== offering.productId) throw new Error(`Supplier product "${item.supplierProductId}" does not match product "${item.productId}".`);
  }
}

const PURCHASE_ORDERS_SHEET = "PurchaseOrders";
const PURCHASE_ORDERS_RANGE = `${PURCHASE_ORDERS_SHEET}!A2:V`;
// A:PONumber(B:string) B:Date C:SupplierId D:PRNumber E:DeliveryDate
// F:PaymentTerms G:Comments H:PreparedBy I:ApprovedBy J:NotedBy K:TotalAmount
// L:Status M:DriveFileLink N:ShipToType O:ShipToId P:ShipToName
// Q:ShipToAddress R:ShipToContact S:CreatedAt T:CreatedBy U:UpdatedBy V:UpdatedAt

// PO line items now live in the canonical `PurchaseOrderItems` tab; they
// are read and written through transactionItemSheets.

const PO_STATUS_HISTORY_SHEET = "PurchaseOrderStatusHistory";
const PO_STATUS_HISTORY_RANGE = `${PO_STATUS_HISTORY_SHEET}!A2:E`;
// A:PONumber B:OldStatus C:NewStatus D:ChangedBy E:ChangedAt

const PO_HEADERS = [
  "PONumber", "Date", "SupplierId", "PRNumber", "DeliveryDate",
  "PaymentTerms", "Comments", "PreparedBy", "ApprovedBy", "NotedBy",
  "TotalAmount", "Status", "DriveFileLink", "ShipToType", "ShipToId",
  "ShipToName", "ShipToAddress", "ShipToContact", "CreatedAt", "CreatedBy",
  "UpdatedBy", "UpdatedAt",
];

const PRINT_TEMPLATE_SHEET = "PurchaseOrderForm";
const PO_NUMBER_PATTERN = /^AIC-PO-(\d{4})-(\d{4})$/;
export class PurchaseOrderNumberConflictError extends Error {}

function businessDateYear(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("A valid PO business date is required to finalize a purchase order.");
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new Error("A valid PO business date is required to finalize a purchase order.");
  return date.slice(0, 4);
}

function normalizeManualPONumber(value: string, date: string): string {
  const normalized = value.trim().toUpperCase(); const match = normalized.match(PO_NUMBER_PATTERN);
  if (!match || Number(match[2]) < 1) throw new Error("PO number must use the format AIC-PO-YYYY-NNNN (0001 through 9999).");
  if (match[1] !== businessDateYear(date)) throw new Error("The PO number year must match the PO business-date year.");
  return normalized;
}

async function generateNextPONumberPostgres(date: string): Promise<string> {
  await txQuery("select pg_advisory_xact_lock(hashtext('aic:purchase-order-number'))");
  const year = businessDateYear(date);
  const [{ max }] = await txQuery<{ max: number | null }>(
    "select max((substring(po_number from 'AIC-PO-[0-9]{4}-([0-9]{4})$'))::int) as max from aic.purchase_orders where po_number like $1",
    [`AIC-PO-${year}-%`],
  );
  const next = Number(max ?? 0) + 1;
  if (next > 9999) throw new Error(`PO number sequence for ${year} is exhausted.`);
  return `AIC-PO-${year}-${String(next).padStart(4, "0")}`;
}

async function assertPONumberAvailablePostgres(poNumber: string): Promise<void> {
  const [existing] = await txQuery<{ po_number: string }>("select po_number from aic.purchase_orders where po_number = $1", [poNumber]);
  if (existing) throw new PurchaseOrderNumberConflictError(`PO #${poNumber} already exists.`);
}

async function replacePurchaseOrderItemsPostgres(poNumber: string, items: PurchaseOrderItem[]): Promise<void> {
  await txQuery("delete from aic.purchase_order_items where po_number = $1", [poNumber]);
  const [{ next }] = await txQuery<{ next: number }>("select coalesce(max(line_no), 0) + 1 as next from aic.purchase_order_items");
  for (const [index, item] of items.entries()) {
    await txQuery(
      `insert into aic.purchase_order_items
       (line_no, po_number, item_no, supplier_product_id, product_id, description_snapshot, quantity, unit_snapshot, cost_per_unit_snapshot, total_amount)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [next + index, poNumber, index + 1, item.supplierProductId || null, item.productId || null, item.description || null,
        item.quantity, item.unit || null, item.pricePerUnit, item.totalAmount],
    );
  }
}

function formatDateMMMMDDYYYY(dateStr: string): string {
  if (!dateStr) return "";
  const d = new Date(dateStr + (dateStr.length === 10 ? "T00:00:00" : ""));
  if (isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function formatDateMMDDYYYY(dateStr: string): string {
  if (!dateStr) return "";
  const d = new Date(dateStr + (dateStr.length === 10 ? "T00:00:00" : ""));
  if (isNaN(d.getTime())) return dateStr;
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
}

async function getSheetTabGid(
  sheets: Awaited<ReturnType<typeof getSheetsClient>>,
  spreadsheetId: string,
  sheetName: string,
): Promise<number> {
  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    ranges: [sheetName],
    fields: "sheets.properties(sheetId,title)",
  });
  const sheet = meta.data.sheets?.find(
    (s) => s.properties?.title === sheetName,
  );
  if (!sheet?.properties?.sheetId)
    throw new Error(`Sheet "${sheetName}" not found.`);
  return sheet.properties.sheetId;
}

function buildExportUrl(spreadsheetId: string, gid: number): string {
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=pdf&portrait=true&size=a4&gridlines=false&gid=${gid}`;
}

async function fetchExportPdfBase64(printUrl: string): Promise<string> {
  const token = await getAccessTokenForFetch();
  const res = await fetch(printUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Failed to export PDF (HTTP ${res.status}).`);
  const buf = await res.arrayBuffer();
  return Buffer.from(buf).toString("base64");
}

async function generateNextPONumber(
  sheets: Awaited<ReturnType<typeof getSheetsClient>>,
  spreadsheetId: string,
  date: string,
): Promise<string> {
  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${PURCHASE_ORDERS_SHEET}!A2:A`,
  });
  const rows = response.data.values || [];
  const year = businessDateYear(date); let max = 0;
  rows.forEach((row) => {
    const raw = String(row[0] ?? "").trim();
    const match = raw.match(PO_NUMBER_PATTERN);
    if (match?.[1] === year) max = Math.max(max, Number(match[2]));
  });
  if (max >= 9999) throw new Error(`PO number sequence for ${year} is exhausted.`);
  return `AIC-PO-${year}-${String(max + 1).padStart(4, "0")}`;
}

async function assertPONumberAvailable(sheets: Awaited<ReturnType<typeof getSheetsClient>>, spreadsheetId: string, poNumber: string): Promise<void> {
  const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${PURCHASE_ORDERS_SHEET}!A2:A` });
  if ((response.data.values || []).some((row) => String(row[0] ?? "").trim() === poNumber)) throw new PurchaseOrderNumberConflictError(`PO #${poNumber} already exists.`);
}

async function findPORow(
  sheets: Awaited<ReturnType<typeof getSheetsClient>>,
  spreadsheetId: string,
  poNumber: string,
): Promise<number> {
  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${PURCHASE_ORDERS_SHEET}!A2:A`,
  });
  const rows = response.data.values || [];
  return (
    rows.findIndex((row) => {
      const val = String(row[0] ?? "").trim();
      return val === poNumber;
    }) + 2
  );
}

export async function getPurchaseOrders(): Promise<PurchaseOrderSummary[]> {
  try {
    let poRows: unknown[][] | null | undefined;
    if (isPostgresBackend()) {
      poRows = await sheetRowsForRange(PURCHASE_ORDERS_RANGE);
    } else {
      const sheets = await getSheetsClient();
      const spreadsheetId = await getDatabaseSpreadsheetId();

      const poResponse = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: PURCHASE_ORDERS_RANGE,
      });

      poRows = poResponse.data.values;
    }
    if (!poRows || poRows.length === 0) return [];

    // Items live in the canonical PurchaseOrderItems tab.
    const itemsByPO = await readPurchaseOrderItems();
    // No catch: missing tabs already read as empty; any other failure must surface, or a later
    // item save would replace this PO's links with an empty list.
    const prLinks = (await readPurchaseRequestSnapshot()).links;
    const linksByLine = new Map<string, { prItemId: string; quantity: number }[]>();
    for (const link of prLinks) {
      const key = `${link.poNumber}#${link.poItemNo}`;
      linksByLine.set(key, [...(linksByLine.get(key) ?? []), { prItemId: link.prItemId, quantity: link.quantity }]);
    }

    const suppliers = await getCompanies().catch(() => []);

    return poRows
      .map((row) => {
        const poNumber = String(row[0] ?? "").trim();
        if (!poNumber) return null;

        const totalAmount = parseFloat(String(row[10] ?? "0")) || 0;

        return {
          poNumber,
          date: String(row[1] ?? "").trim(),
          supplierId: String(row[2] ?? "").trim(),
          prNumber: String(row[3] ?? "").trim() || undefined,
          deliveryDate: String(row[4] ?? "").trim() || undefined,
          paymentTerms: String(row[5] ?? "").trim() || undefined,
          comments: String(row[6] ?? "").trim() || undefined,
          preparedBy: String(row[7] ?? "").trim(),
          approvedBy: String(row[8] ?? "").trim() || undefined,
          notedBy: String(row[9] ?? "").trim() || undefined,
          totalAmount,
          status: String(row[11] ?? "created").trim() || "created",
          driveFileLink: String(row[12] ?? "").trim() || undefined,
          shipToType: String(row[13] ?? "").trim() as "company" | "warehouse" || undefined,
          shipToId: String(row[14] ?? "").trim() || undefined,
          shipToName: String(row[15] ?? "").trim() || undefined,
          shipToAddress: String(row[16] ?? "").trim() || undefined,
          shipToContact: String(row[17] ?? "").trim() || undefined,
          createdAt: String(row[18] ?? "").trim(),
          createdBy: String(row[19] ?? "").trim() || undefined,
          updatedBy: String(row[20] ?? "").trim() || undefined,
          updatedDate: String(row[21] ?? "").trim() || undefined,
          items: (itemsByPO.get(poNumber) || []).map((item) => {
            const links = linksByLine.get(`${poNumber}#${item.itemNo}`);
            return links ? { ...item, prLinks: links } : item;
          }),
        };
      })
      .filter((d): d is NonNullable<typeof d> => d != null)
      .map((data) => {
        const supplier = suppliers.find(
          (s) => s.companyId === data.supplierId || s.id === data.supplierId,
        );
        return {
          ...data,
          supplierName: supplier?.companyName || data.supplierId,
        } as PurchaseOrderSummary;
      })
      .sort((a, b) => {
        return b.poNumber.localeCompare(a.poNumber, undefined, { numeric: true });
      });
  } catch (error) {
    console.error("Failed to fetch purchase orders:", error);
    throw error;
  }
}

export async function processPurchaseOrder(
  payload: CreatePurchaseOrderPayload,
  userId = "",
  options: { allowManualNumber?: boolean } = {},
): Promise<PurchaseOrderResponse> {
  // PR-linked saves take the shared lock so two POs cannot claim the same PR quantity.
  if (hasPrLinks(payload.items)) return withInventoryLock(() => processPurchaseOrderUnlocked(payload, userId, options));
  return processPurchaseOrderUnlocked(payload, userId, options);
}

async function processPurchaseOrderUnlocked(
  payload: CreatePurchaseOrderPayload,
  userId: string,
  options: { allowManualNumber?: boolean },
): Promise<PurchaseOrderResponse> {
  if (isPostgresBackend()) {
    return inTransaction((currentActor() ?? userId) || "system:purchase-orders", async () => {
      await txQuery("select pg_advisory_xact_lock(hashtext('aic:purchase-orders'))");

      const isDraft = payload.status === "draft";
      let poNumber: string;
      if (isDraft) {
        poNumber = `DRAFT-${Math.floor(Date.now() / 1000)}`;
      } else if (payload.poNumberMode === "manual") {
        if (!options.allowManualNumber) throw new Error("Forbidden. Admin access is required to enter a PO number manually.");
        if (!payload.poNumber?.trim()) throw new Error("A manual PO number is required.");
        poNumber = normalizeManualPONumber(payload.poNumber, payload.date);
      } else {
        poNumber = await generateNextPONumberPostgres(payload.date);
      }
      await assertPONumberAvailablePostgres(poNumber);

      const suppliers = await getCompanies();
      const supplier = suppliers.find((entry) => entry.companyId === payload.supplierId);
      if (!supplier) throw new Error(`Supplier "${payload.supplierId}" not found.`);
      await validateCatalogItemsForSupplier(payload.items, payload.supplierId);
      const prLinks = await preparePrLinks(poNumber, poNumber, payload.items, userId);
      const prNumber = prLinks.rows.length ? prLinks.prNumbers : payload.prNumber || "";
      const totalAmount = payload.items.reduce((sum, item) => sum + item.quantity * (item.pricePerUnit || 0), 0);
      const createdAt = new Date().toISOString();
      const headerRow = [
        poNumber, payload.date, payload.supplierId, prNumber, payload.deliveryDate || "",
        payload.paymentTerms || "", payload.comments || "", payload.preparedBy || "",
        payload.approvedBy || "", payload.notedBy || "", String(totalAmount),
        payload.status || "created", "", payload.shipToType || "", payload.shipToId || "",
        payload.shipToName || "", payload.shipToAddress || "", payload.shipToContact || "",
        createdAt, userId, userId, createdAt,
      ];
      await upsertSheetRows(PURCHASE_ORDERS_SHEET, PO_HEADERS, [headerRow]);
      await replacePurchaseOrderItemsPostgres(poNumber, payload.items);
      if (prLinks.rows.length) await replaceLinksForPurchaseOrder(poNumber, prLinks.rows);

      return {
        success: true,
        poNumber,
        supplierName: supplier.companyName,
        address: supplier.address || "",
        tin: supplier.tin || "",
        date: payload.date,
        prNumber: prNumber || undefined,
        preparedBy: payload.preparedBy,
        approvedBy: payload.approvedBy,
        notedBy: payload.notedBy,
        comments: payload.comments,
        items: payload.items,
        status: payload.status || "created",
        totalAmount,
      };
    });
  }
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    let poNumber: string;
    const isDraft = payload.status === "draft";

    if (isDraft) {
      poNumber = `DRAFT-${Math.floor(Date.now() / 1000)}`;
    } else {
      if (payload.poNumberMode === "manual") {
        if (!options.allowManualNumber) throw new Error("Forbidden. Admin access is required to enter a PO number manually.");
        if (!payload.poNumber?.trim()) throw new Error("A manual PO number is required.");
        poNumber = normalizeManualPONumber(payload.poNumber, payload.date);
      } else {
        poNumber = await generateNextPONumber(sheets, spreadsheetId, payload.date);
      }
      // Sheets appends are not transactional; recheck immediately before writing.
      await assertPONumberAvailable(sheets, spreadsheetId, poNumber);
    }

    const suppliers = await getCompanies();
    const supplier = suppliers.find((s) => s.companyId === payload.supplierId);
    if (!supplier)
      throw new Error(`Supplier "${payload.supplierId}" not found.`);
    await validateCatalogItemsForSupplier(payload.items, payload.supplierId);
    const prLinks = await preparePrLinks(poNumber, poNumber, payload.items, userId);
    const prNumber = prLinks.rows.length ? prLinks.prNumbers : payload.prNumber || "";
    const supplierName = supplier.companyName;
    const address = supplier.address || "";
    const tin = supplier.tin || "";

    // Calculate total amount
    const totalAmount = payload.items.reduce((sum, item) => {
      const total = item.quantity * (item.pricePerUnit || 0);
      return sum + total;
    }, 0);

    const createdAt = new Date().toISOString();
    const headerRow = [
      poNumber, // A: PONumber
      payload.date, // B: Date
      payload.supplierId, // C: SupplierId
      prNumber, // D: PRNumber (derived from PR links when present)
      payload.deliveryDate || "", // E: DeliveryDate
      payload.paymentTerms || "", // F: PaymentTerms
      payload.comments || "", // G: Comments
      payload.preparedBy || "", // H: PreparedBy
      payload.approvedBy || "", // I: ApprovedBy
      payload.notedBy || "", // J: NotedBy
      String(totalAmount), // K: TotalAmount
      payload.status || "created", // L: Status
      "", // M: DriveFileLink
      payload.shipToType || "", payload.shipToId || "", payload.shipToName || "", payload.shipToAddress || "", payload.shipToContact || "",
      createdAt, userId, userId, createdAt,
    ];

    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: PURCHASE_ORDERS_RANGE,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [headerRow] },
    });

    await replacePurchaseOrderItems(poNumber, payload.items);
    if (prLinks.rows.length) await replaceLinksForPurchaseOrder(poNumber, prLinks.rows);

    return {
      success: true,
      poNumber,
      supplierName,
      address,
      tin,
      date: payload.date,
      prNumber: prNumber || undefined,
      preparedBy: payload.preparedBy,
      approvedBy: payload.approvedBy,
      notedBy: payload.notedBy,
      comments: payload.comments,
      items: payload.items,
      status: payload.status || "created",
      totalAmount,
    };
  } catch (error) {
    console.error("Failed to process purchase order:", error);
    throw error;
  }
}

export async function updatePurchaseOrder(
  poNumber: string,
  payload: Partial<CreatePurchaseOrderPayload> & { status?: string },
  userId = "",
  options: { allowManualNumber?: boolean } = {},
): Promise<PurchaseOrderSummary> {
  // Any item save may add, change or drop PR links; take the shared lock for those.
  if (payload.items) return withInventoryLock(() => updatePurchaseOrderUnlocked(poNumber, payload, userId, options));
  return updatePurchaseOrderUnlocked(poNumber, payload, userId, options);
}

async function updatePurchaseOrderUnlocked(
  poNumber: string,
  payload: Partial<CreatePurchaseOrderPayload> & { status?: string },
  userId: string,
  options: { allowManualNumber?: boolean },
): Promise<PurchaseOrderSummary> {
  if (isPostgresBackend()) {
    return inTransaction((currentActor() ?? userId) || "system:purchase-orders", async () => {
      await txQuery("select pg_advisory_xact_lock(hashtext('aic:purchase-orders'))");
      const [current] = await txQuery<{
        po_number: string; po_date: string; supplier_id: string; pr_number: string;
        delivery_date: string; payment_terms: string; comments: string; prepared_by: string;
        approved_by: string; noted_by: string; total_amount: string; status: string;
        drive_file_link: string; ship_to_type: string; ship_to_id: string; ship_to_name: string;
        ship_to_address: string; ship_to_contact: string; created_at: string; created_by: string;
        updated_by: string; updated_at: string;
      }>(`select po_number, po_date::text, supplier_id, pr_number, delivery_date::text,
                 payment_terms, comments, prepared_by, approved_by, noted_by, total_amount::text,
                 status, drive_file_link, ship_to_type, ship_to_id, ship_to_name, ship_to_address,
                 ship_to_contact, created_at::text, created_by, updated_by, updated_at::text
          from aic.purchase_orders where po_number = $1`, [poNumber]);
      if (!current) throw new Error(`PO #${poNumber} not found.`);

      const oldStatus = String(current.status || "created").trim();
      const newStatus = payload.status ?? oldStatus;
      if (!poNumber.startsWith("DRAFT-") && (payload.poNumberMode === "manual" || payload.poNumber)) {
        throw new Error("Finalized purchase orders cannot be renumbered.");
      }

      let effectivePONumber = poNumber;
      const isFinalizingDraft = poNumber.startsWith("DRAFT-") && newStatus !== "draft";
      if (isFinalizingDraft) {
        const effectiveDate = payload.date ?? String(current.po_date || "").trim();
        if (payload.poNumberMode === "manual") {
          if (!options.allowManualNumber) throw new Error("Forbidden. Admin access is required to enter a PO number manually.");
          if (!payload.poNumber?.trim()) throw new Error("A manual PO number is required.");
          effectivePONumber = normalizeManualPONumber(payload.poNumber, effectiveDate);
        } else {
          effectivePONumber = await generateNextPONumberPostgres(effectiveDate);
        }
        await assertPONumberAvailablePostgres(effectivePONumber);
      }

      const prLinks = payload.items ? await preparePrLinks(poNumber, effectivePONumber, payload.items, userId) : null;
      const totalAmount = payload.items
        ? payload.items.reduce((sum, item) => sum + item.quantity * (item.pricePerUnit || 0), 0)
        : parseFloat(String(current.total_amount || "0")) || 0;
      const updatedAt = new Date().toISOString();
      const updatedRow = [
        effectivePONumber,
        payload.date ?? String(current.po_date || "").trim(),
        payload.supplierId ?? String(current.supplier_id || "").trim(),
        prLinks?.rows.length
          ? prLinks.prNumbers
          : payload.prNumber !== undefined
            ? payload.prNumber
            : String(current.pr_number || "").trim(),
        payload.deliveryDate !== undefined ? payload.deliveryDate : String(current.delivery_date || "").trim(),
        payload.paymentTerms !== undefined ? payload.paymentTerms : String(current.payment_terms || "").trim(),
        payload.comments !== undefined ? payload.comments : String(current.comments || "").trim(),
        payload.preparedBy ?? String(current.prepared_by || "").trim(),
        payload.approvedBy !== undefined ? payload.approvedBy : String(current.approved_by || "").trim(),
        payload.notedBy !== undefined ? payload.notedBy : String(current.noted_by || "").trim(),
        String(totalAmount),
        newStatus,
        String(current.drive_file_link || "").trim(),
        payload.shipToType ?? String(current.ship_to_type || "").trim(),
        payload.shipToId ?? String(current.ship_to_id || "").trim(),
        payload.shipToName ?? String(current.ship_to_name || "").trim(),
        payload.shipToAddress ?? String(current.ship_to_address || "").trim(),
        payload.shipToContact ?? String(current.ship_to_contact || "").trim(),
        String(current.created_at || "").trim(),
        String(current.created_by || "").trim(),
        userId || String(current.updated_by || "").trim(),
        updatedAt,
      ];

      if (effectivePONumber !== poNumber) {
        await upsertSheetRows(PURCHASE_ORDERS_SHEET, PO_HEADERS, [updatedRow]);
        await txQuery("update aic.purchase_order_status_history set po_number = $2 where po_number = $1", [poNumber, effectivePONumber]);
        await txQuery("update aic.purchase_order_items set po_number = $2 where po_number = $1", [poNumber, effectivePONumber]);
        await renameLinksPurchaseOrder(poNumber, effectivePONumber);
        await txQuery("delete from aic.purchase_orders where po_number = $1", [poNumber]);
      }

      await upsertSheetRows(PURCHASE_ORDERS_SHEET, PO_HEADERS, [updatedRow]);
      if (newStatus !== oldStatus) {
        const [{ next }] = await txQuery<{ next: number }>("select coalesce(max(line_no), 0) + 1 as next from aic.purchase_order_status_history");
        await txQuery(
          `insert into aic.purchase_order_status_history
           (line_no, po_number, old_status, new_status, changed_by, changed_at)
           values ($1,$2,$3,$4,$5,$6)`,
          [next, effectivePONumber, oldStatus, newStatus, userId || "System", updatedAt],
        );
      }
      if (payload.items) {
        await replacePurchaseOrderItemsPostgres(effectivePONumber, payload.items);
        await replaceLinksForPurchaseOrder(effectivePONumber, prLinks?.rows ?? []);
      }

      const suppliers = await getCompanies();
      const supplier = suppliers.find((entry) => entry.companyId === updatedRow[2] || entry.id === updatedRow[2]);
      return {
        poNumber: effectivePONumber,
        date: String(updatedRow[1]),
        supplierId: String(updatedRow[2]),
        supplierName: supplier?.companyName || String(updatedRow[2]),
        prNumber: String(updatedRow[3]) || undefined,
        deliveryDate: String(updatedRow[4]) || undefined,
        paymentTerms: String(updatedRow[5]) || undefined,
        comments: String(updatedRow[6]) || undefined,
        preparedBy: String(updatedRow[7]),
        approvedBy: String(updatedRow[8]) || undefined,
        notedBy: String(updatedRow[9]) || undefined,
        totalAmount,
        status: newStatus,
        driveFileLink: String(updatedRow[12]) || undefined,
        shipToType: String(updatedRow[13]) as "company" | "warehouse" || undefined,
        shipToId: String(updatedRow[14]) || undefined,
        shipToName: String(updatedRow[15]) || undefined,
        shipToAddress: String(updatedRow[16]) || undefined,
        shipToContact: String(updatedRow[17]) || undefined,
        createdAt: String(updatedRow[18]),
        createdBy: String(updatedRow[19]) || undefined,
        updatedBy: String(updatedRow[20]) || undefined,
        updatedDate: String(updatedRow[21]) || undefined,
        items: payload.items || [],
      };
    });
  }
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    const poRowNumber = await findPORow(sheets, spreadsheetId, poNumber);
    if (poRowNumber <= 1) throw new Error(`PO #${poNumber} not found.`);

    const currentResponse = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${PURCHASE_ORDERS_SHEET}!A${poRowNumber}:V${poRowNumber}`,
    });
    const currentRow = currentResponse.data.values?.[0] || [];
    const oldStatus = String(currentRow[11] ?? "created").trim();
    const newStatus = payload.status ?? oldStatus;
    if (!poNumber.startsWith("DRAFT-") && (payload.poNumberMode === "manual" || payload.poNumber)) {
      throw new Error("Finalized purchase orders cannot be renumbered.");
    }
    const updatedAt = new Date().toISOString();

    let effectivePONumber = poNumber;
    const isFinalizingDraft = poNumber.startsWith("DRAFT-") && newStatus !== "draft";
    if (isFinalizingDraft) {
      const effectiveDate = payload.date ?? String(currentRow[1] ?? "").trim();
      if (payload.poNumberMode === "manual") {
        if (!options.allowManualNumber) throw new Error("Forbidden. Admin access is required to enter a PO number manually.");
        if (!payload.poNumber?.trim()) throw new Error("A manual PO number is required.");
        effectivePONumber = normalizeManualPONumber(payload.poNumber, effectiveDate);
      } else effectivePONumber = await generateNextPONumber(sheets, spreadsheetId, effectiveDate);
      await assertPONumberAvailable(sheets, spreadsheetId, effectivePONumber);
    }

    const prLinks = payload.items ? await preparePrLinks(poNumber, String(effectivePONumber), payload.items, userId) : null;

    const totalAmount = payload.items
      ? payload.items.reduce(
          (sum, item) => sum + item.quantity * (item.pricePerUnit || 0),
          0,
        )
      : parseFloat(String(currentRow[10] ?? "0")) || 0;

    const updatedRow = [
      String(effectivePONumber), // A
      payload.date ?? String(currentRow[1] ?? "").trim(), // B
      payload.supplierId ?? String(currentRow[2] ?? "").trim(), // C
      prLinks?.rows.length
        ? prLinks.prNumbers
        : payload.prNumber !== undefined
          ? payload.prNumber
          : String(currentRow[3] ?? "").trim(), // D (derived from PR links when present)
      payload.deliveryDate !== undefined
        ? payload.deliveryDate
        : String(currentRow[4] ?? "").trim(), // E
      payload.paymentTerms !== undefined
        ? payload.paymentTerms
        : String(currentRow[5] ?? "").trim(), // F
      payload.comments !== undefined
        ? payload.comments
        : String(currentRow[6] ?? "").trim(), // G
      payload.preparedBy ?? String(currentRow[7] ?? "").trim(), // H
      payload.approvedBy !== undefined
        ? payload.approvedBy
        : String(currentRow[8] ?? "").trim(), // I
      payload.notedBy !== undefined
        ? payload.notedBy
        : String(currentRow[9] ?? "").trim(), // J
      String(totalAmount), // K
      newStatus, // L
      String(currentRow[12] ?? "").trim(), // M: DriveFileLink
      payload.shipToType ?? String(currentRow[13] ?? "").trim(),
      payload.shipToId ?? String(currentRow[14] ?? "").trim(),
      payload.shipToName ?? String(currentRow[15] ?? "").trim(),
      payload.shipToAddress ?? String(currentRow[16] ?? "").trim(),
      payload.shipToContact ?? String(currentRow[17] ?? "").trim(),
      String(currentRow[18] ?? "").trim(), String(currentRow[19] ?? "").trim(),
      userId || String(currentRow[20] ?? "").trim(), updatedAt,
    ];

    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${PURCHASE_ORDERS_SHEET}!A${poRowNumber}:V${poRowNumber}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [updatedRow] },
    });

    if (isFinalizingDraft) {
      try {
        const history = await sheets.spreadsheets.values.get({ spreadsheetId, range: PO_STATUS_HISTORY_RANGE }).catch(() => ({ data: { values: [] } }));
        const historyUpdates = (history.data.values || []).map((row, index) => ({ row, rowNumber: index + 2 })).filter(({ row }) => String(row[0] ?? "").trim() === poNumber);
        const data = historyUpdates.map(({ rowNumber }) => ({ range: `${PO_STATUS_HISTORY_SHEET}!A${rowNumber}`, values: [[effectivePONumber]] }));
        if (data.length) await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "USER_ENTERED", data } });
        await renamePurchaseOrderItemReferences(poNumber, effectivePONumber);
        await renameLinksPurchaseOrder(poNumber, effectivePONumber);
      } catch (error) {
        throw new Error(`PO was finalized as ${effectivePONumber}, but not all child references were updated: ${error instanceof Error ? error.message : "unknown error"}`);
      }
    }

    if (newStatus !== oldStatus) {
      try {
        await sheets.spreadsheets.values.append({
          spreadsheetId,
          range: PO_STATUS_HISTORY_RANGE,
          valueInputOption: "USER_ENTERED",
          requestBody: {
            values: [
              [
                String(effectivePONumber),
                oldStatus,
                newStatus,
                userId || "System",
                updatedAt,
              ],
            ],
          },
        });
      } catch (e) {
        console.warn("Failed to log PO status change:", e);
      }
    }

    if (effectivePONumber !== poNumber && !payload.items && !isFinalizingDraft) {
      await renamePurchaseOrderItemReferences(poNumber, String(effectivePONumber));
      await renameLinksPurchaseOrder(poNumber, String(effectivePONumber));
    }

    if (payload.items) {
      // replacePurchaseOrderItems clears the PO's existing rows before writing.
      await replacePurchaseOrderItems(String(effectivePONumber), payload.items);
      await replaceLinksForPurchaseOrder(String(effectivePONumber), prLinks?.rows ?? []);
    }

    const suppliers = await getCompanies().catch(() => []);
    const supplier = suppliers.find(
      (s) => s.companyId === updatedRow[2] || s.id === updatedRow[2],
    );

    return {
      poNumber: effectivePONumber,
      date: updatedRow[1],
      supplierId: updatedRow[2],
      supplierName: supplier?.companyName || updatedRow[2],
      prNumber: updatedRow[3] || undefined,
      deliveryDate: updatedRow[4] || undefined,
      paymentTerms: updatedRow[5] || undefined,
      comments: updatedRow[6] || undefined,
      preparedBy: updatedRow[7],
      approvedBy: updatedRow[8] || undefined,
      notedBy: updatedRow[9] || undefined,
      totalAmount: parseFloat(updatedRow[10]) || 0,
      status: updatedRow[11],
      driveFileLink: updatedRow[12] || undefined,
      shipToType: updatedRow[13] as "company" | "warehouse" || undefined,
      shipToId: updatedRow[14] || undefined, shipToName: updatedRow[15] || undefined,
      shipToAddress: updatedRow[16] || undefined, shipToContact: updatedRow[17] || undefined,
      createdAt: updatedRow[18], createdBy: updatedRow[19] || undefined,
      updatedBy: updatedRow[20] || undefined, updatedDate: updatedRow[21] || undefined,
      items: payload.items || [],
    };
  } catch (error) {
    console.error("Failed to update purchase order:", error);
    throw error;
  }
}

export async function deletePurchaseOrder(poNumber: string): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? "system:purchase-orders", async () => {
      await txQuery("select pg_advisory_xact_lock(hashtext('aic:purchase-orders'))");
      const [current] = await txQuery<{ po_number: string }>(
        "select po_number from aic.purchase_orders where po_number = $1",
        [poNumber],
      );
      if (!current) throw new Error(`PO #${poNumber} not found.`);
      try {
        await txQuery(
          "update aic.purchase_orders set status = 'deleted', updated_at = now() where po_number = $1",
          [poNumber],
        );
      } catch (error) {
        if (pgErrorCode(error) === "23503") throw new Error(`PO #${poNumber} is in use and can't be deleted.`);
        throw error;
      }
    });
    return;
  }
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    const poRowNumber = await findPORow(sheets, spreadsheetId, poNumber);
    if (poRowNumber <= 1) throw new Error(`PO #${poNumber} not found.`);

    const currentResponse = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${PURCHASE_ORDERS_SHEET}!A${poRowNumber}:V${poRowNumber}`,
    });
    const currentRow = currentResponse.data.values?.[0] || [];
    const updatedRow = [...currentRow];
    while (updatedRow.length < 22) updatedRow.push("");
    updatedRow[11] = "deleted"; // Column L: Status

    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${PURCHASE_ORDERS_SHEET}!A${poRowNumber}:V${poRowNumber}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [updatedRow] },
    });
  } catch (error) {
    console.error("Failed to delete purchase order:", error);
    throw error;
  }
}

export async function populateAndExportPurchaseOrderFormPdf(
  poNumber: string,
): Promise<{
  pdfBase64: string;
  printUrl: string;
}> {
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();

  const poRowNumber = await findPORow(sheets, spreadsheetId, poNumber);
  if (poRowNumber <= 1) throw new Error(`PO #${poNumber} not found.`);

  const poResponse = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${PURCHASE_ORDERS_SHEET}!A${poRowNumber}:V${poRowNumber}`,
  });
  const poRow = poResponse.data.values?.[0] || [];

  const date = String(poRow[1] ?? "").trim();
  const supplierId = String(poRow[2] ?? "").trim();
  const comments = String(poRow[6] ?? "").trim();
  const preparedBy = String(poRow[7] ?? "").trim();
  const approvedBy = String(poRow[8] ?? "").trim();
  const notedBy = String(poRow[9] ?? "").trim();
  const totalAmount = parseFloat(String(poRow[10] ?? "0")) || 0;

  const poItems = (await getPurchaseOrderItems()).get(poNumber) ?? [];

  const suppliers = await getCompanies();
  const supplier = suppliers.find(
    (s) => s.companyId === supplierId || s.id === supplierId,
  );
  const supplierName = supplier?.companyName || supplierId;
  const address = supplier?.address || "";
  const tin = supplier?.tin || "";

  // Clear existing items rows
  await sheets.spreadsheets.values.clear({
    spreadsheetId,
    range: `${PRINT_TEMPLATE_SHEET}!A15:H52`,
  });

  const templateRows = poItems.map((item) => [
    item.itemNo,
    item.description,
    item.quantity,
    item.unit,
    item.pricePerUnit,
    item.totalAmount,
  ]);

  const formattedDate = formatDateMMMMDDYYYY(date);

  const batchData: Array<{ range: string; values: (string | number)[][] }> = [
    { range: `${PRINT_TEMPLATE_SHEET}!H6`, values: [[formattedDate]] },
    { range: `${PRINT_TEMPLATE_SHEET}!H7`, values: [[poNumber]] },
    { range: `${PRINT_TEMPLATE_SHEET}!A9`, values: [[supplierName]] },
    { range: `${PRINT_TEMPLATE_SHEET}!A10`, values: [[address]] },
    { range: `${PRINT_TEMPLATE_SHEET}!A11`, values: [[tin]] },
  ];

  const itemStartRow = 15;
  templateRows.forEach((row, idx) => {
    const rowNum = itemStartRow + idx;
    if (rowNum <= 52) {
      batchData.push(
        { range: `${PRINT_TEMPLATE_SHEET}!A${rowNum}`, values: [[row[0]]] },
        {
          range: `${PRINT_TEMPLATE_SHEET}!B${rowNum}:D${rowNum}`,
          values: [[row[1]]],
        },
        { range: `${PRINT_TEMPLATE_SHEET}!E${rowNum}`, values: [[row[2]]] },
        { range: `${PRINT_TEMPLATE_SHEET}!F${rowNum}`, values: [[row[3]]] },
        { range: `${PRINT_TEMPLATE_SHEET}!G${rowNum}`, values: [[row[4]]] },
        { range: `${PRINT_TEMPLATE_SHEET}!H${rowNum}`, values: [[row[5]]] },
      );
    }
  });

  batchData.push(
    { range: `${PRINT_TEMPLATE_SHEET}!H53`, values: [[totalAmount]] },
    { range: `${PRINT_TEMPLATE_SHEET}!B55:D57`, values: [[comments]] },
    { range: `${PRINT_TEMPLATE_SHEET}!C60`, values: [[preparedBy]] },
    { range: `${PRINT_TEMPLATE_SHEET}!G60`, values: [[approvedBy]] },
    { range: `${PRINT_TEMPLATE_SHEET}!C63`, values: [[notedBy]] },
  );

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: "USER_ENTERED",
      data: batchData,
    },
  });

  const gid = await getSheetTabGid(sheets, spreadsheetId, PRINT_TEMPLATE_SHEET);
  const printUrl = buildExportUrl(spreadsheetId, gid);
  const pdfBase64 = await fetchExportPdfBase64(printUrl);

  return { pdfBase64, printUrl };
}

export async function exportPurchaseOrderFormPdf(): Promise<{
  pdfBase64: string;
  printUrl: string;
}> {
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const gid = await getSheetTabGid(sheets, spreadsheetId, PRINT_TEMPLATE_SHEET);
  const printUrl = buildExportUrl(spreadsheetId, gid);
  const pdfBase64 = await fetchExportPdfBase64(printUrl);
  return { pdfBase64, printUrl };
}

export async function getPOStatusHistory(
  poNumber?: string,
): Promise<POStatusEntry[]> {
  if (isPostgresBackend()) {
    const rows = await sheetRowsForRange(PO_STATUS_HISTORY_RANGE);
    let entries: POStatusEntry[] = rows.map((row) => ({
      poNumber: String(row[0] ?? "").trim(), oldStatus: String(row[1] ?? "").trim(),
      newStatus: String(row[2] ?? "").trim(), changedBy: String(row[3] ?? "").trim(),
      changedAt: String(row[4] ?? "").trim(),
    })).filter((entry) => entry.poNumber);
    if (poNumber) entries = entries.filter((entry) => entry.poNumber === poNumber);
    return entries;
  }
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  try {
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: PO_STATUS_HISTORY_RANGE,
    });
    const rows = response.data.values || [];
    let entries: POStatusEntry[] = rows
      .map((row) => ({
        poNumber: String(row[0] ?? "").trim(),
        oldStatus: String(row[1] ?? "").trim(),
        newStatus: String(row[2] ?? "").trim(),
        changedBy: String(row[3] ?? "").trim(),
        changedAt: String(row[4] ?? "").trim(),
      }))
      .filter((e) => e.poNumber);
    if (poNumber) {
      entries = entries.filter((e) => e.poNumber === poNumber);
    }
    return entries;
  } catch {
    return [];
  }
}
