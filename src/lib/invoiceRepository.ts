import { invoicePrintItems, serviceOwnerCompanyId, type ServiceInvoiceContext } from "./serviceInvoicePresentation";
import { currentActor, inTransaction, isPostgresBackend, txQuery } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { findRecordRow } from "@/lib/recordRow";
import { commitDocumentWithHandover } from "@/lib/documentHandoverCommit";
import { allocateInvoiceDiscounts, resolveInvoiceDiscount, hydrateInvoiceDiscount, invoiceDiscountSnapshot, invoiceTotals, type InvoiceDiscountData } from "./serviceInvoiceDiscounts";
import { assertInvoiceFitsOrder, billingTypeForKind, effectiveBillingType, BILLED_INVOICE_STATUSES, SalesOrderBillingError, type InvoiceKind } from "./salesOrders/billing";
import { parseInvoiceMetadata, paymentStatusFor, validatePaymentStatus, assertUnpaid, requireStatusReason, type InvoiceTrackingData } from "./serviceInvoiceTracking";
import {
  getSheetsClient,
  getDatabaseSpreadsheetId,
  getAccessTokenForFetch,
  getDriveUploadClient,
} from "@/lib/googleSheets";
import { getCustomers, getCompanies } from "@/lib/companySheets";
import { billedPartyDetails } from "./deliveryPrintForm";
import {
  type InvoicePaymentStatus,
  CreateServiceInvoicePayload,
  ServiceInvoiceResponse,
  ServiceInvoiceSummary,
  ServiceInvoiceItem,
} from "@/types/serviceInvoice";
import { replaceChildRowsInPlace } from "@/lib/sheetChildRows";
import { getUserById, getUsers } from "@/lib/userSheets";
import { getDeliveryReceipts, resolveDeliveryReceiptDeliveredBy, resolveDeliveryReceiptReferences } from "@/lib/deliverySheets";
import { ensureAutomaticDocumentHandover } from "@/lib/documentHandoverSheets";
import { getOrderDetail, postFulfillments, type Actor } from "@/lib/salesOrders/service";
import { getProducts } from "@/lib/productSheets";
import { validateManualCategories, validateSalesInvoiceCategories } from "@/lib/serviceInvoiceFilters";
import { getContracts } from "@/lib/contractSheets";
import { InvoiceBillingError, validateInvoiceBilling, type InvoiceBillingMode } from "@/lib/serviceInvoiceBilling";
import { readSalesOrderListSnapshot, readSalesOrderById } from "@/lib/salesOrders/repository";


export interface UpdateServiceInvoicePayload extends Partial<CreateServiceInvoicePayload> {
  status?: string;
  manualCategories?: string[];
  statusReason?: string;
}

export interface ManualServiceCompletionInput {
  completionDate: string;
  technicianUserId: string;
  notes: string;
}

export function createInvoiceRepository(invoiceKind: "service" | "sales") {

  const resolveDiscount: typeof resolveInvoiceDiscount = (items, manual, source) => resolveInvoiceDiscount(items, manual, source, invoiceKind);
  const validateBilling: typeof validateInvoiceBilling = (input, contract, allowInactive) => {
    if (invoiceKind === "sales") {
      if (input.billingMode === "PMS_CONTRACT" || input.contractId) throw new InvoiceBillingError("PMS contract billing belongs to Service Invoices.");
      return { billingMode: "REGULAR", contractId: "", manualCategories: validateSalesInvoiceCategories(input.manualCategories) };
    }
    return validateInvoiceBilling(input, contract, allowInactive);
  };
  function validateInvoiceItems(items: ServiceInvoiceItem[], draft: boolean) {
    if (!Array.isArray(items) || (!draft && !items.length)) throw new InvoiceBillingError("At least one invoice item is required.");
    if (items.some(item => item.notation || (item.includedInPackage !== undefined && typeof item.includedInPackage !== "boolean"))) throw new InvoiceBillingError("Invalid invoice line type.");
    if (invoiceKind === "sales" && items.some(item => item.includedInPackage)) throw new InvoiceBillingError("Package inclusions belong to Service Invoices.");
    for (const item of items) if (item.includedInPackage) { item.unitPrice = 0; item.amount = 0; item.discountAmount = 0; }
    if (!draft && items.some(item => item.includedInPackage) && !items.some(item => !item.includedInPackage && item.unitPrice > 0)) throw new InvoiceBillingError("A package needs a priced item.");
    if (items.some(item => !item.description?.trim() || !Number.isFinite(item.quantity) || item.quantity <= 0 || !Number.isFinite(item.unitPrice) || item.unitPrice < 0)) throw new InvoiceBillingError("Invoice items need a description, positive quantity, and a non-negative price.");
  }
  async function serviceContextForDr(drNumber?: number | null): Promise<ServiceInvoiceContext> {
    if (!drNumber) return { version: 1 };
    const dr = (await getDeliveryReceipts()).find(row => row.drNumber === drNumber);
    if (!dr) throw new InvoiceBillingError("The selected Delivery Receipt was not found.");
    // A DR "for" a client (e.g. a contract release billed to a parent) is serviced at that client.
    const site = dr.forCompanyId ? (await getCompanies()).find(c => c.companyId === dr.forCompanyId) : undefined;
    if (site) return { version: 1, serviceCompanyId: site.companyId, serviceCompanyName: site.companyName, drCompanyId: dr.companyId };
    return { version: 1, serviceCompanyId: dr.companyId, serviceCompanyName: dr.companyName };
  }
  /** The center a DR-less Service Invoice is for. It prints as "Service location" and owns the contract / Sales Order. */
  async function serviceContextForLocation(customerId: string, locationId: string): Promise<ServiceInvoiceContext> {
    const center = (await getCompanies()).find(c => c.companyId === locationId);
    if (!center || center.billingCompanyId !== customerId || center.status !== "active") throw new InvoiceBillingError("The service location must be an active center billed through the customer.");
    return { version: 1, serviceCompanyId: center.companyId, serviceCompanyName: center.companyName };
  }
  /** A center that is billed through a registered company is never the customer: the registered company is. */
  function assertNotBilledThroughAnother(customer: { companyName: string; billingCompanyId?: string }, companies: { companyId: string; companyName: string }[]) {
    if (invoiceKind !== "service" || !customer.billingCompanyId) return;
    const registered = companies.find(c => c.companyId === customer.billingCompanyId)?.companyName ?? customer.billingCompanyId;
    throw new InvoiceBillingError(`Bill ${registered} and set ${customer.companyName} as the service location.`);
  }
  async function resolveInvoicePic(id: string | undefined) {
    if (!id?.trim()) throw new InvoiceBillingError("Assigned PIC is required for invoice delivery.");
    const user = await getUserById(id.trim());
    if (!user?.fullName.trim()) throw new InvoiceBillingError("Assigned PIC must be an application user.");
    return { assignedPicUserId: user.userId, assignedPicName: user.fullName };
  }
  /**
   * Billing rules for an invoice linked to a Sales Order: it must be the order's
   * billing type (unless it was already linked before the type was set) and must
   * not push the order's invoiced total above its grand total.
   */
  async function assertSalesOrderBillable(salesOrderId: string, invoiceNo: string, items: ServiceInvoiceItem[], discountAmount: number | undefined, alreadyLinked: boolean): Promise<void> {
    const [detail, linked] = await Promise.all([getOrderDetail(salesOrderId), readSalesOrderLinkedInvoices(salesOrderId)]);
    const others = linked.filter((invoice) => !(invoice.invoiceKind === invoiceKind && invoice.invoiceNo === invoiceNo));
    try {
      assertInvoiceFitsOrder({
        salesOrderNo: detail.order.salesOrderNo,
        billingType: alreadyLinked ? billingTypeForKind(invoiceKind) : effectiveBillingType(detail.order, detail.category, others),
        invoiceKind,
        orderTotal: detail.totals.grandTotal,
        others,
        invoiceTotal: invoiceTotals({ items, discountAmount, invoiceKind }).grandTotal,
      });
    } catch (error) {
      // Routes report InvoiceBillingError as a 4xx validation message.
      if (error instanceof SalesOrderBillingError) throw new InvoiceBillingError(error.message);
      throw error;
    }
  }
const SERVICE_INVOICES_SHEET = invoiceKind === "sales" ? "SalesInvoices" : "ServiceInvoices";
const SERVICE_TECHNICIAN_REQUIRED = "Service Technician is required before finalizing a Service Invoice.";
const SERVICE_INVOICES_RANGE = `${SERVICE_INVOICES_SHEET}!A2:U`;
// The append range locates the logical table. Restrict it to the invoice-number
// column so a stray value in a later column cannot shift an entire row right.
const SERVICE_INVOICES_APPEND_RANGE = `${SERVICE_INVOICES_SHEET}!A2:A`;
const SERVICE_INVOICES_HEADERS = [
  "InvoiceNo", "Date", "CustomerId", "PreparedBy", "CreatedBy", "CreatedAt",
  "UpdatedBy", "UpdatedAt", "Status", "DriveFileLink", "ContractId", "DRNo",
  "AssignedTechnicianUserId", "AssignedTechnicianName", "ServiceReportId",
  "ServiceReportStatus", "PONumber", "TRNumber", "SalesOrderId",
  "ManualCompletionData", "ReferenceMode",
] as const;
// A:InvoiceNo B:Date C:CustomerId D:PreparedBy E:CreatedBy F:CreatedAt G:UpdatedBy H:UpdatedAt I:Status J:DriveFileLink K:ContractId L:DRNo
// M:AssignedTechnicianUserId N:AssignedTechnicianName O:ServiceReportId P:ServiceReportStatus
// Q:PONumber R:TRNumber S:SalesOrderId T:ManualCompletionData U:ReferenceMode

const SERVICE_INVOICE_ITEMS_SHEET = invoiceKind === "sales" ? "SalesInvoiceItems" : "ServiceInvoiceItems";
const SERVICE_INVOICE_ITEMS_RANGE = `${SERVICE_INVOICE_ITEMS_SHEET}!A2:G`;
const SERVICE_INVOICE_ITEMS_APPEND_RANGE = `${SERVICE_INVOICE_ITEMS_SHEET}!A2:A`;
// A:InvoiceNo B:Description C:Qty D:UnitPrice E:Amount F:ProductId G:ProductCategoryId

const INVOICE_TABLE = invoiceKind === "sales" ? "aic.sales_invoices" : "aic.service_invoices";
const INVOICE_ITEMS_TABLE = invoiceKind === "sales" ? "aic.sales_invoice_items" : "aic.service_invoice_items";
const takeInvoiceLock = () => txQuery("select pg_advisory_xact_lock(hashtext('aic:invoices'))");
const blankToNull = (value: unknown) => (String(value ?? "").trim() === "" ? null : value);

/**
 * Runs `work` in one transaction under the invoices lock on PostgreSQL; plain on Sheets. A save that also writes the
 * Sales Order (fulfillments) passes `salesOrders` so it takes the Sales Order lock first, the same order a Sales Order
 * edit uses (order lock, then invoice lock); the reverse order could deadlock two concurrent requests.
 */
function inInvoiceTx<T>(userId: string, work: () => Promise<T>, options: { salesOrders?: boolean } = {}): Promise<T> {
  if (!isPostgresBackend()) return work();
  return inTransaction(currentActor() ?? userId, async () => {
    if (options.salesOrders) await txQuery("select pg_advisory_xact_lock(hashtext('aic:sales-orders'))");
    await takeInvoiceLock();
    return work();
  });
}

/** The 21 header cells (A:U) of one invoice, or undefined when there is none. */
async function readInvoiceRow(invoiceNo: string): Promise<string[] | undefined> {
  const wanted = invoiceNo.trim();
  return findRecordRow(SERVICE_INVOICES_SHEET, "U", (id) => id === wanted);
}

/** PostgreSQL: replaces an invoice's lines (the item tables have no key, so delete and insert). */
async function replaceInvoiceItems(invoiceNo: string, items: (string | number)[][]): Promise<void> {
  await txQuery(`delete from ${INVOICE_ITEMS_TABLE} where invoice_no = $1`, [invoiceNo]);
  if (!items.length) return;
  const [{ next }] = await txQuery<{ next: number }>(`select coalesce(max(line_no), 0) + 1 as next from ${INVOICE_ITEMS_TABLE}`);
  for (const [index, item] of items.entries()) {
    await txQuery(
      `insert into ${INVOICE_ITEMS_TABLE} (line_no, invoice_no, description, qty, unit_price, amount, product_id, product_category_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [next + index, invoiceNo, item[1], item[2], item[3], item[4], blankToNull(item[5]), blankToNull(item[6])],
    );
  }
}

/**
 * PostgreSQL: a reference whose target is not in the database (an imported record pointing at a customer, contract,
 * DR or Sales Order that did not come across) is stored empty instead of breaking its foreign key. The imported value
 * stays in import_raw, and reads still show it.
 */
async function withResolvableReferences(row: (string | number)[]): Promise<(string | number)[]> {
  const checks: [number, string, string, boolean][] = [
    [2, "aic.companies", "company_id", false],
    ...(invoiceKind === "service" ? [[10, "aic.contracts", "contract_id", false] as [number, string, string, boolean]] : []),
    [11, "aic.delivery_receipts", "dr_number", true],
    [18, "aic.sales_orders", "sales_order_id", false],
  ];
  const result = [...row];
  for (const [index, table, column, numeric] of checks) {
    const value = String(result[index] ?? "").trim();
    if (!value) continue;
    if (numeric && !/^\d+$/.test(value)) { result[index] = ""; continue; }
    const [found] = await txQuery(`select 1 from ${table} where ${column} = $1${numeric ? "::integer" : ""}`, [value]);
    if (!found) result[index] = "";
  }
  return result;
}

/** PostgreSQL: adds a new invoice with its lines. A number that exists (in any status, deleted included) is refused. */
async function insertInvoice(row: (string | number)[], items: (string | number)[][]): Promise<void> {
  const invoiceNo = String(row[0]).trim();
  const [taken] = await txQuery(`select 1 from ${INVOICE_TABLE} where invoice_no = $1`, [invoiceNo]);
  if (taken) throw new Error(`Invoice No. "${invoiceNo}" already exists. Please check the number on the paper.`);
  await upsertSheetRows(SERVICE_INVOICES_SHEET, SERVICE_INVOICES_HEADERS, [await withResolvableReferences(row)]);
  await replaceInvoiceItems(invoiceNo, items);
}

/** Writes named header cells of an existing invoice, leaving every other column as it is. */
async function writeInvoiceCells(invoiceNo: string, cells: Partial<Record<(typeof SERVICE_INVOICES_HEADERS)[number], string>>): Promise<void> {
  const headers = Object.keys(cells) as (typeof SERVICE_INVOICES_HEADERS)[number][];
  if (!headers.length) return;
  if (isPostgresBackend()) {
    const [exists] = await txQuery(`select 1 from ${INVOICE_TABLE} where invoice_no = $1`, [invoiceNo]);
    if (!exists) throw new Error("Invoice not found.");
    await upsertSheetRows(SERVICE_INVOICES_SHEET, ["InvoiceNo", ...headers], [[invoiceNo, ...headers.map((header) => cells[header])]]);
    return;
  }
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
  if (rowNumber <= 1) throw new Error("Invoice not found.");
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data: headers.map((header) => ({
    range: `${SERVICE_INVOICES_SHEET}!${String.fromCharCode(65 + SERVICE_INVOICES_HEADERS.indexOf(header))}${rowNumber}`, values: [[cells[header] ?? ""]],
  })) } });
}

async function readServiceInvoiceItemValues(sheets: Awaited<ReturnType<typeof getSheetsClient>>, spreadsheetId: string): Promise<string[][]> {
  try {
    const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: SERVICE_INVOICE_ITEMS_RANGE });
    return (response.data.values || []) as string[][];
  } catch (error) {
    const status = (error as { code?: number; response?: { status?: number } }).response?.status ?? (error as { code?: number }).code;
    if (status !== 400) throw error;
    const legacy = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICE_ITEMS_SHEET}!A2:E` });
    return (legacy.data.values || []) as string[][];
  }
}

async function ensureServiceInvoiceItemCatalogHeaders(sheets: Awaited<ReturnType<typeof getSheetsClient>>, spreadsheetId: string): Promise<void> {
  const metadata = await sheets.spreadsheets.get({ spreadsheetId, ranges: [SERVICE_INVOICE_ITEMS_SHEET], fields: "sheets.properties(sheetId,title,gridProperties.columnCount)" });
  const tab = metadata.data.sheets?.find((entry) => entry.properties?.title === SERVICE_INVOICE_ITEMS_SHEET)?.properties;
  if (tab?.sheetId == null) throw new Error("ServiceInvoiceItems tab was not found.");
  if ((tab.gridProperties?.columnCount ?? 0) < 7) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ updateSheetProperties: { properties: { sheetId: tab.sheetId, gridProperties: { columnCount: 7 } }, fields: "gridProperties.columnCount" } }] } });
  }
  const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICE_ITEMS_SHEET}!F1:G1` });
  const headers = response.data.values?.[0] || [];
  if (headers[0] === "ProductId" && headers[1] === "ProductCategoryId") return;
  if (headers.some((value) => String(value || "").trim())) throw new Error("ServiceInvoiceItems columns F:G are already in use; product links cannot be saved.");
  await sheets.spreadsheets.values.update({ spreadsheetId, range: `${SERVICE_INVOICE_ITEMS_SHEET}!F1:G1`, valueInputOption: "RAW", requestBody: { values: [["ProductId", "ProductCategoryId"]] } });
}

/** `keepIds` are products the invoice already carries; they stay valid after deactivation, anything else must be active. */
async function itemCatalogReferences(items: ServiceInvoiceItem[], keepIds: ReadonlySet<string> = new Set()): Promise<Array<{ productId: string; categoryId: string }>> {
  if (!items.some((item) => item.productId)) return items.map(() => ({ productId: "", categoryId: "" }));
  const products = await getProducts();
  return items.map((item) => {
    if (!item.productId) return { productId: "", categoryId: "" };
    const product = products.find((candidate) => candidate.productId === item.productId);
    if (!product) throw new Error(`Product "${item.productId}" was not found.`);
    if (product.status !== "active" && !keepIds.has(product.productId)) throw new Error(`Product "${product.productCode}" is inactive and cannot be added to an invoice.`);
    return { productId: product.productId, categoryId: product.productCategoryId };
  });
}

const PRINT_TEMPLATE_SHEET = "ServiceInvoiceForm";
// Template cells (ServiceInvoiceForm):
//   CustomerName -> B5:E5 (write to anchor cell B5)
//   TIN          -> B6
//   Address      -> B7
//   Date         -> B2:F2 (write to anchor cell B2)
//   PO / SO-TR   -> B4:F4 (two text lines below the date)
//   Items        -> rows 10-28 (B=Description, C=Qty, D=UnitPrice, E=Amount [formula/calculated])
//   PreparedBy   -> A35 (write to anchor cell A35)
const TEMPLATE_ITEM_START_ROW = 10;
const TEMPLATE_ITEM_END_ROW = 28;

// Invoice numbers typed from the physical paper are numeric. When a draft
// (DRAFT-*) is promoted to a real status, the next sequential number is
// generated from the highest existing numeric invoice number.


function appendedRowNumber(updatedRange: string | null | undefined, sheetName: string, endColumn: string, rowCount: number): number {
  const range = updatedRange || "";
  const match = new RegExp(`^'?${sheetName}'?!A(\\d+):${endColumn}(\\d+)$`).exec(range);
  if (!match || Number(match[2]) - Number(match[1]) + 1 !== rowCount) {
    throw new Error(`${sheetName} append landed outside columns A:${endColumn} or wrote an unexpected number of rows (${range || "no range returned"}).`);
  }
  return Number(match[1]);
}

/**
 * Generates the next sequential Service Invoice number by scanning existing
 * non-draft invoice numbers and incrementing the highest numeric value.
 * Draft placeholders ("DRAFT-...") are ignored so they never reserve a number.
 */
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

/** Descriptions are stored and printed in ALL CAPS. */
function normalizeDescription(desc: string): string {
  return (desc || "").trim().toUpperCase();
}

/**
 * Resolved assigned-technician pair. The field names keep the historical
 * `deliveredBy` spelling: the values are the technician stored in ServiceInvoices
 * M/N, or the linked Delivery Receipt's technician snapshot.
 */
type DeliveredByResolution = {
  deliveredById?: string;
  deliveredByName?: string;
};

type ManualCompletionData = InvoiceTrackingData & {
  billingMode?: InvoiceBillingMode;
  billingHistory?: Array<{ fromContractId: string; toContractId: string; billingMode: InvoiceBillingMode; changedBy: string; changedAt: string }>;
  manualCategories?: string[];
  withholdingApplied?: boolean;
  replacesInvoiceNo?: string;
  replacementInvoiceNo?: string;
  status?: "COMPLETED" | "REVERSED";
  completionDate?: string;
  technicianId?: string;
  technicianName?: string;
  notes?: string;
  fulfillmentIds?: string[];
};

function parseManualCompletionData(value: unknown): ManualCompletionData {
  return parseInvoiceMetadata(value) as ManualCompletionData;
}

/** A linked DR wins, then a direct Sales Order, then manual document references. */
async function resolveInvoiceReferences(payload: Pick<CreateServiceInvoicePayload, "drNumber" | "salesOrderId" | "poNo" | "trNo" | "referenceMode">): Promise<{ poNo: string; trNo: string; salesOrderId?: string }> {
  if (payload.drNumber !== undefined && payload.drNumber !== null) {
    const { noChargeReason, ...references } = await resolveDeliveryReceiptReferences(payload.drNumber);
    // Warranty, gift and sample DRs are free; they are never invoiced.
    if (noChargeReason) throw new InvoiceBillingError("A no-charge DR can't be billed.");
    return references;
  }
  const salesOrderId = String(payload.salesOrderId ?? "").trim();
  if (payload.referenceMode === "TR_NUMBER") {
    return { poNo: String(payload.poNo ?? "").trim(), trNo: String(payload.trNo ?? "").trim() };
  }
  if (salesOrderId) {
    const order = await getOrderDetail(salesOrderId);
    return { poNo: order.order.customerPONo || "", trNo: order.order.salesOrderNo || "", salesOrderId };
  }
  return { poNo: String(payload.poNo ?? "").trim(), trNo: String(payload.trNo ?? "").trim() };
}

/** Applies the Service Invoice source-of-truth rules for its assignee. */
async function resolveAssignedTechnician(payload: { assignedTechnicianUserId?: string; deliveredById?: string }): Promise<{ assignedTechnicianUserId: string; assignedTechnicianName: string }> {
  // `deliveredById` is accepted as the legacy name of the same field.
  const id = String(payload.assignedTechnicianUserId ?? payload.deliveredById ?? "").trim();
  if (!id) return { assignedTechnicianUserId: "", assignedTechnicianName: "" };
  const user = await getUserById(id);
  if (!user) throw new Error(`Assigned technician user "${id}" not found.`);
  return { assignedTechnicianUserId: user.userId, assignedTechnicianName: user.fullName };
}

async function resolveServiceInvoiceDeliveredBy(
  payload: Pick<CreateServiceInvoicePayload, "drNumber" | "deliveredById">,
  isFinal = false,
): Promise<DeliveredByResolution> {
  if (payload.drNumber !== undefined && payload.drNumber !== null) {
    const inherited = await resolveDeliveryReceiptDeliveredBy(payload.drNumber);
    if (invoiceKind === "service" && isFinal && inherited.identityError) throw new Error(inherited.identityError);

    return {
      deliveredById: inherited.deliveredById,
      deliveredByName: inherited.deliveredByName,
    };
  }

  const requestedId = payload.deliveredById?.trim();
  if (!requestedId) {
    if (invoiceKind === "service" && isFinal) throw new Error(SERVICE_TECHNICIAN_REQUIRED);
    return {};
  }
  const user = await getUserById(requestedId);
  if (!user?.fullName.trim()) {
    throw new Error("Assigned Technician must be an active application user.");
  }
  return { deliveredById: user.userId, deliveredByName: user.fullName };
}

/**
 * Resolves the "Full Name - Position Title" line for the print template by
 * joining the current user (Users sheet) with their position (Positions sheet).
 */
async function resolvePreparedByTitle(
  userId: string,
  fallback: string,
): Promise<string> {
  if (!userId) return fallback;
  try {
    const [{ getUsers }, { getPositions }] = await Promise.all([
      import("@/lib/userSheets"),
      import("@/lib/positionSheets"),
    ]);
    const users = await getUsers();
    const user = users.find((u) => u.userId === userId);
    if (!user) return fallback;
    let label = user.fullName || fallback;
    if (user.positionId) {
      const positions = await getPositions();
      const pos = positions.find((p) => p.positionId === user.positionId);
      if (pos?.positionTitle) label += ` - ${pos.positionTitle}`;
    }
    return label;
  } catch {
    return fallback;
  }
}

/** Resolves just the position title (Positions sheet) for a user, if any. */
async function resolvePreparedByPosition(
  userId: string,
): Promise<string> {
  if (!userId) return "";
  try {
    const [{ getUsers }, { getPositions }] = await Promise.all([
      import("@/lib/userSheets"),
      import("@/lib/positionSheets"),
    ]);
    const users = await getUsers();
    const user = users.find((u) => u.userId === userId);
    if (!user?.positionId) return "";
    const positions = await getPositions();
    const pos = positions.find((p) => p.positionId === user.positionId);
    return pos?.positionTitle || "";
  } catch {
    return "";
  }
}

/** Finds the 1-based row of an invoice in ServiceInvoices (0 if not found). */
async function findInvoiceRow(
  sheets: Awaited<ReturnType<typeof getSheetsClient>>,
  spreadsheetId: string,
  invoiceNo: string,
): Promise<number> {
  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SERVICE_INVOICES_SHEET}!A2:A`,
  });
  const rows = response.data.values || [];
  return (
    rows.findIndex(
      (row) => String(row[0] ?? "").trim() === String(invoiceNo).trim(),
    ) + 2
  );
}

/** Finds all item rows in ServiceInvoiceItems for a given invoice. */
async function findInvoiceItemRows(
  sheets: Awaited<ReturnType<typeof getSheetsClient>>,
  spreadsheetId: string,
  invoiceNo: string,
): Promise<Array<{ rowNumber: number; rowData: string[] }>> {
  const rows = await readServiceInvoiceItemValues(sheets, spreadsheetId);
  const result: Array<{ rowNumber: number; rowData: string[] }> = [];
  rows.forEach((row, idx) => {
    if (String(row[0] ?? "").trim() === String(invoiceNo).trim()) {
      result.push({ rowNumber: idx + 2, rowData: row });
    }
  });
  return result;
}

const legacyScanCache = new Map<string, { scanned: boolean; expiresAt: number }>();
async function identifyLegacyScan(link: string): Promise<boolean | undefined> {
  const fileId = link.match(/\/d\/([a-zA-Z0-9_-]+)/)?.[1] ?? link.match(/[?&]id=([a-zA-Z0-9_-]+)/)?.[1];
  if (!fileId) return undefined;
  const cached = legacyScanCache.get(fileId);
  if (cached && cached.expiresAt > Date.now()) return cached.scanned;
  try {
    const drive = await getDriveUploadClient();
    const file = await drive.files.get({ fileId, fields: "name,trashed" });
    const name = file.data.name || "";
    const scanned = !file.data.trashed && name.startsWith("SI-SCANNED_");
    if (!name.startsWith("SI-SCANNED_") && !name.startsWith("SI-")) return undefined;
    if (legacyScanCache.size > 1000) legacyScanCache.clear();
    legacyScanCache.set(fileId, { scanned, expiresAt: Date.now() + 300_000 });
    return scanned;
  } catch { return undefined; }
}

/** Tracking stays in the existing T metadata cell; no new sheet schema. */
async function updateServiceInvoicePayment(invoiceNo: string, value: unknown, userId: string): Promise<void> {
  const paymentStatus = validatePaymentStatus(value);
  if (isPostgresBackend()) {
    return inInvoiceTx(userId, async () => {
      const row = await readInvoiceRow(invoiceNo);
      if (!row) throw new Error("Invoice not found.");
      if (!["created", "paid"].includes(String(row[8]))) throw new Error("Payment labels can only be changed on active invoices.");
      const metadata = parseManualCompletionData(row[19]);
      const previousStatus = paymentStatusFor(String(row[8]), metadata);
      if (paymentStatus === previousStatus) return;
      const changedAt = new Date().toISOString();
      await writeInvoiceCells(invoiceNo, {
        ManualCompletionData: JSON.stringify({ ...metadata, paymentStatus, paymentHistory: [...(Array.isArray(metadata.paymentHistory) ? metadata.paymentHistory : []), { status: paymentStatus, previousStatus, changedBy: userId, changedAt }] }),
        UpdatedBy: userId, UpdatedAt: changedAt, Status: "created",
      });
    });
  }
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
  if (rowNumber <= 1) throw new Error("Invoice not found.");
  const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:U${rowNumber}` });
  const row = response.data.values?.[0] ?? [];
  if (!["created", "paid"].includes(String(row[8]))) throw new Error("Payment labels can only be changed on active invoices.");
  const metadata = parseManualCompletionData(row[19]);
  const previousStatus = paymentStatusFor(String(row[8]), metadata);
  if (paymentStatus === previousStatus) return;
  const changedAt = new Date().toISOString();
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data: [
    { range: `${SERVICE_INVOICES_SHEET}!T${rowNumber}`, values: [[JSON.stringify({ ...metadata, paymentStatus, paymentHistory: [...(Array.isArray(metadata.paymentHistory) ? metadata.paymentHistory : []), { status: paymentStatus, previousStatus, changedBy: userId, changedAt }] })]] },
    { range: `${SERVICE_INVOICES_SHEET}!G${rowNumber}:I${rowNumber}`, values: [[userId, changedAt, "created"]] },
  ] } });
}

async function recordServiceInvoiceScan(invoiceNo: string, fileLink: string, userId: string): Promise<void> {
  if (isPostgresBackend()) {
    return inInvoiceTx(userId, async () => {
      const row = await readInvoiceRow(invoiceNo);
      if (!row) throw new Error("Invoice not found.");
      const scannedAt = new Date().toISOString();
      await writeInvoiceCells(invoiceNo, {
        DriveFileLink: fileLink,
        ManualCompletionData: JSON.stringify({ ...parseManualCompletionData(row[19]), scannedFileLink: fileLink, scannedBy: userId, scannedAt }),
        UpdatedBy: userId, UpdatedAt: scannedAt,
      });
    });
  }
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
  if (rowNumber <= 1) throw new Error("Invoice not found.");
  const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICES_SHEET}!T${rowNumber}` });
  const metadata = parseManualCompletionData(response.data.values?.[0]?.[0]);
  const scannedAt = new Date().toISOString();
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data: [
    { range: `${SERVICE_INVOICES_SHEET}!J${rowNumber}`, values: [[fileLink]] },
    { range: `${SERVICE_INVOICES_SHEET}!T${rowNumber}`, values: [[JSON.stringify({ ...metadata, scannedFileLink: fileLink, scannedBy: userId, scannedAt })]] },
    { range: `${SERVICE_INVOICES_SHEET}!G${rowNumber}:H${rowNumber}`, values: [[userId, scannedAt]] },
  ] } });
}

/** Every item row of this invoice kind, from whichever backend is active. */
async function readInvoiceItemRows(): Promise<string[][]> {
  if (isPostgresBackend()) return sheetRowsForRange(SERVICE_INVOICE_ITEMS_RANGE);
  return readServiceInvoiceItemValues(await getSheetsClient(), await getDatabaseSpreadsheetId());
}

/** Fetches and groups service invoice rows into summaries by InvoiceNo. */
async function getServiceInvoices(): Promise<ServiceInvoiceSummary[]> {
  try {
    const [invRows, itemsResponse] = isPostgresBackend()
      ? await Promise.all([sheetRowsForRange(SERVICE_INVOICES_RANGE), sheetRowsForRange(SERVICE_INVOICE_ITEMS_RANGE)])
      : await (async () => {
          const sheets = await getSheetsClient();
          const spreadsheetId = await getDatabaseSpreadsheetId();
          const [invResponse, items] = await Promise.all([
            sheets.spreadsheets.values.get({ spreadsheetId, range: SERVICE_INVOICES_RANGE }),
            readServiceInvoiceItemValues(sheets, spreadsheetId),
          ]);
          return [invResponse.data.values, items] as const;
        })();

    if (!invRows || invRows.length === 0) return [];

    const itemRows = itemsResponse;
    const itemsByInvoice = new Map<string, ServiceInvoiceItem[]>();
    for (const itemRow of itemRows) {
      const invoiceNo = String(itemRow[0] ?? "").trim();
      if (!invoiceNo) continue;
      const item: ServiceInvoiceItem = {
        productId: String(itemRow[5] ?? "").trim() || undefined,
        productCategoryId: String(itemRow[6] ?? "").trim() || undefined,
        description: String(itemRow[1] ?? "").trim(),
        quantity: parseFloat(String(itemRow[2] ?? "0")) || 0,
        unitPrice: parseFloat(String(itemRow[3] ?? "0")) || 0,
        amount: parseFloat(String(itemRow[4] ?? "0")) || 0,
      };
      if (!itemsByInvoice.has(invoiceNo)) itemsByInvoice.set(invoiceNo, []);
      itemsByInvoice.get(invoiceNo)!.push(item);
    }

    const companies = await getCompanies().catch(() => []);
    const userNames = new Map((await getUsers().catch(() => [])).map((user) => [user.userId, user.fullName?.trim()]));

    const summaries = invRows
      .map((row) => {
        const invoiceNo = String(row[0] ?? "").trim();
        if (!invoiceNo) return null;
        const status = String(row[8] ?? "created").trim() || "created";
        const manualCompletion = parseManualCompletionData(row[19]);
        const discountData = invoiceDiscountSnapshot(manualCompletion.discountData);
        hydrateInvoiceDiscount(itemsByInvoice.get(invoiceNo) || [], discountData);
        if (status === "deleted") return null;
        return {
          invoiceNo,
          date: String(row[1] ?? "").trim(),
          serviceContext: manualCompletion.serviceContext,
          customerId: String(row[2] ?? "").trim(),
          preparedBy: String(row[3] ?? "").trim(),
          createdBy: String(row[4] ?? "").trim() || undefined,
          createdAt: String(row[5] ?? "").trim(),
          updatedBy: String(row[6] ?? "").trim() || undefined,
          updatedAt: String(row[7] ?? "").trim() || undefined,
          status: status === "paid" ? "created" : status,
          paymentStatus: paymentStatusFor(status, manualCompletion),
          statusReason: manualCompletion.statusReason,
          trackerSyncStatus: (manualCompletion.trackerSync as { status?: "synced" | "failed" | "needs_review" } | undefined)?.status,
          scannedFileLink: manualCompletion.scannedFileLink,
          scannedStatus: manualCompletion.scannedFileLink ? "scanned" : "not_scanned",
          driveFileLink: String(row[9] ?? "").trim() || undefined,
          contractId: String(row[10] ?? "").trim() || undefined,
          drNumber: row[11]
            ? parseInt(String(row[11]), 10) || undefined
            : undefined,
          invoiceKind,
          assignedPicUserId: manualCompletion.assignedPicUserId,
          assignedPicName: manualCompletion.assignedPicName,
          assignedTechnicianUserId: String(row[12] ?? "").trim() || undefined,
          assignedTechnicianName: String(row[13] ?? "").trim() || undefined,
          serviceReportId: String(row[14] ?? "").trim() || undefined,
          serviceReportStatus: String(row[15] ?? "").trim() || undefined,
          poNo: String(row[16] ?? "").trim() || undefined,
          trNo: String(row[17] ?? "").trim() || undefined,
          salesOrderId: String(row[18] ?? "").trim() || undefined,
          referenceMode: row[20] === "TR_NUMBER" ? "TR_NUMBER" : "SALES_ORDER",
          manualCompletionStatus: manualCompletion.status,
          manualCategories: manualCompletion.manualCategories,
          billingMode: manualCompletion.billingMode,
          manualCompletionDate: manualCompletion.completionDate,
          manualCompletionTechnicianId: manualCompletion.technicianId,
          manualCompletionTechnicianName: manualCompletion.technicianName,
          manualCompletionNotes: manualCompletion.notes,
          manualCompletionFulfillmentIds: manualCompletion.fulfillmentIds,
          replacesInvoiceNo: manualCompletion.replacesInvoiceNo,
          replacementInvoiceNo: manualCompletion.replacementInvoiceNo,
          items: itemsByInvoice.get(invoiceNo) || [],
          discountSettings: discountData?.discountSettings,
          discountAmount: discountData?.discountAmount,
          withholdingApplied: manualCompletion.withholdingApplied,
        };
      })
      .filter((d): d is NonNullable<typeof d> => d != null)
      .map((data) => {
        const company = companies.find(
          (c) => c.companyId === data.customerId || c.id === data.customerId,
        );
        return {
          ...data,
          companyName: company?.companyName || data.customerId,
          createdByName: userNames.get(data.createdBy ?? "") || data.preparedBy || data.createdBy,
          updatedByName: userNames.get(data.updatedBy ?? "") || data.updatedBy,
        } as ServiceInvoiceSummary;
      })
      .sort((a, b) => {
        const aNumber = Number(a.invoiceNo);
        const bNumber = Number(b.invoiceNo);
        const aIsNumeric = Number.isFinite(aNumber);
        const bIsNumeric = Number.isFinite(bNumber);

        // Paper invoice numbers are numeric. Keep draft placeholders after
        // finalized invoices while preserving a predictable order among them.
        if (aIsNumeric && bIsNumeric) return bNumber - aNumber;
        if (aIsNumeric) return -1;
        if (bIsNumeric) return 1;
        return b.invoiceNo.localeCompare(a.invoiceNo);
      });
    // The list reads synchronized Q/R values in one Sheets request. Resolving a
    // DR or Sales Order per invoice here exhausts the Sheets read quota.
    // Existing uploaded scans used the SI-SCANNED_ filename convention.
    for (let index = 0; index < summaries.length; index += 5) {
      await Promise.all(summaries.slice(index, index + 5).map(async invoice => {
        if (!invoice.scannedFileLink && invoice.driveFileLink) {
          const scan = await identifyLegacyScan(invoice.driveFileLink);
          invoice.scannedFileLink = scan === true ? invoice.driveFileLink : undefined;
          invoice.scannedStatus = scan === true ? "scanned" : "not_scanned";
          invoice.scanVerificationPending = scan === undefined;
        }
      }));
    }
    const storedStatuses = new Map(invRows.map(row => [String(row[0]).trim(), String(row[8]).trim()]));
    const linkedIds = new Set(summaries.filter(invoice => ["draft", "created"].includes(storedStatuses.get(invoice.invoiceNo) || "")).map(invoice => invoice.salesOrderId).filter(Boolean));
    if (linkedIds.size) {
      const source = await readSalesOrderListSnapshot();
      for (const order of source.orders.filter(order => linkedIds.has(order.salesOrderId))) {
        const group = summaries.filter(invoice => invoice.salesOrderId === order.salesOrderId && ["draft", "created", "paid"].includes(invoice.status));
        // Keep cent allocations already saved for this order version. Historical
        // invoices without a snapshot pick up discounts on their first read.
        const allocations = allocateInvoiceDiscounts({ order, items: source.items.filter(item => item.salesOrderId === order.salesOrderId) }, group.map(invoice => ({ ...invoice, status: storedStatuses.get(invoice.invoiceNo), discountData: { discountSettings: invoice.discountSettings, discountAmount: invoice.discountAmount ?? 0, itemDiscounts: [] } })), invoiceKind);
        group.forEach((invoice, index) => {
          if (!["draft", "created"].includes(storedStatuses.get(invoice.invoiceNo) || "")) return;
          invoice.discountSettings = allocations[index].discountSettings;
          invoice.discountAmount = allocations[index].discountAmount;
          hydrateInvoiceDiscount(invoice.items, allocations[index]);
        });
      }
    }
    return summaries;
  } catch (error) {
    console.error("Failed to fetch service invoices:", error);
    throw error;
  }
}

/** Populates the ServiceInvoiceForm print template with the given data. */
async function populateServiceInvoiceTemplate(
  sheets: Awaited<ReturnType<typeof getSheetsClient>>,
  spreadsheetId: string,
  data: {
    companyName: string;
    address: string;
    tin: string;
    date: string;
    preparedBy: string;
    poNo?: string;
    trNo?: string;
    items: ServiceInvoiceItem[];
    serviceContext?: ServiceInvoiceContext;
    discountSettings?: import("./discounts").DiscountSettings;
    discountAmount?: number;
  },
): Promise<void> {
  // Write amounts explicitly so package inclusions and notation have blank cells.
  await sheets.spreadsheets.values.clear({
    spreadsheetId,
    range: `${PRINT_TEMPLATE_SHEET}!B${TEMPLATE_ITEM_START_ROW}:E${TEMPLATE_ITEM_END_ROW}`,
  });

  const formattedDate = formatDateMMDDYYYY(data.date);

  const amounts: Array<[string]> = [];
  const descriptions: Array<[string]> = [];
  const quantities: Array<[string]> = [];
  const unitPrices: Array<[string]> = [];
  const maxItems = TEMPLATE_ITEM_END_ROW - TEMPLATE_ITEM_START_ROW + 1;
  const printItems = invoicePrintItems(data.items, data.serviceContext);
  if (printItems.length > maxItems) throw new InvoiceBillingError("Invoice exceeds the printable item rows, including service location.");
  printItems.forEach((item) => {
    descriptions.push([normalizeDescription(item.description)]);
    quantities.push([item.notation ? "" : String(item.quantity)]);
    amounts.push([item.notation || item.includedInPackage ? "" : String(item.quantity * item.unitPrice)]);
    unitPrices.push([item.notation || item.includedInPackage ? "" : String(item.unitPrice)]);
  });

  const itemCount = descriptions.length;
  const dataValues: Array<{
    range: string;
    values: Array<Array<string>>;
  }> = [
    { range: `${PRINT_TEMPLATE_SHEET}!B5`, values: [[data.companyName]] },
    { range: `${PRINT_TEMPLATE_SHEET}!B6`, values: [[data.tin]] },
    { range: `${PRINT_TEMPLATE_SHEET}!B7`, values: [[data.address]] },
    { range: `${PRINT_TEMPLATE_SHEET}!B2`, values: [[formattedDate]] },
    { range: `${PRINT_TEMPLATE_SHEET}!B4`, values: [[`PO No.: ${data.poNo || "—"}    SO / TR No.: ${data.trNo || "—"}`]] },
    { range: `${PRINT_TEMPLATE_SHEET}!A35`, values: [[data.preparedBy]] },
  ];

  if (itemCount > 0) {
    const lastRow = TEMPLATE_ITEM_START_ROW + itemCount - 1;
    dataValues.push(
      { range: `${PRINT_TEMPLATE_SHEET}!E${TEMPLATE_ITEM_START_ROW}:E${lastRow}`, values: amounts },
      {
        range: `${PRINT_TEMPLATE_SHEET}!B${TEMPLATE_ITEM_START_ROW}:B${lastRow}`,
        values: descriptions,
      },
      {
        range: `${PRINT_TEMPLATE_SHEET}!C${TEMPLATE_ITEM_START_ROW}:C${lastRow}`,
        values: quantities,
      },
      {
        range: `${PRINT_TEMPLATE_SHEET}!D${TEMPLATE_ITEM_START_ROW}:D${lastRow}`,
        values: unitPrices,
      },
    );
  }

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: "USER_ENTERED",
      data: dataValues,
    },
  });
}

/**
 * Processes a new service invoice.
 */
async function processServiceInvoice(
  payload: CreateServiceInvoicePayload,
  userId = "",
  copyExistingBilling = false,
  copiedServiceContext?: ServiceInvoiceContext,
): Promise<ServiceInvoiceResponse> {
  if (!isPostgresBackend()) return processServiceInvoiceImpl(payload, userId, copyExistingBilling, copiedServiceContext);
  // One transaction under the invoices lock: the number check, the Sales Order total check, the
  // header, the lines, the handover and the discount allocation commit together or not at all.
  return inTransaction(currentActor() ?? userId, async () => {
    await takeInvoiceLock();
    return processServiceInvoiceImpl(payload, userId, copyExistingBilling, copiedServiceContext);
  });
}

async function processServiceInvoiceImpl(
  payload: CreateServiceInvoicePayload,
  userId: string,
  copyExistingBilling: boolean,
  copiedServiceContext?: ServiceInvoiceContext,
): Promise<ServiceInvoiceResponse> {
  const pg = isPostgresBackend();
  try {
    validateInvoiceItems(payload.items, payload.status === "draft");
    if (payload.status && !["draft", "created"].includes(payload.status)) throw new Error("Invalid invoice status for creation.");
    if (payload.status === "cancelled") throw new Error("Use Cancel and create corrected copy to cancel a Service Invoice.");
    let sheets!: Awaited<ReturnType<typeof getSheetsClient>>;
    let spreadsheetId = "";
    if (!pg) { sheets = await getSheetsClient(); spreadsheetId = await getDatabaseSpreadsheetId(); }

    const isDraft = payload.status === "draft";
    let invoiceNo = String(payload.invoiceNo ?? "").trim();

    if (!invoiceNo) {
      if (isDraft) {
        invoiceNo = `DRAFT-${Date.now()}`;
      } else {
        throw new Error("Invoice No. is required.");
      }
    }

    if (!pg && !invoiceNo.startsWith("DRAFT-")) {
      const allRows = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${SERVICE_INVOICES_SHEET}!A2:A`,
      });
      const existingNos = (allRows.data.values || [])
        .map((row) => String(row[0] ?? "").trim())
        .filter(Boolean);
      if (existingNos.includes(invoiceNo)) {
        throw new Error(
          `Invoice No. "${invoiceNo}" already exists. Please check the number on the paper.`,
        );
      }
    }

    if (pg && !invoiceNo.startsWith("DRAFT-")) {
      const [taken] = await txQuery(`select 1 from ${INVOICE_TABLE} where invoice_no = $1`, [invoiceNo]);
      if (taken) throw new Error(`Invoice No. "${invoiceNo}" already exists. Please check the number on the paper.`);
    }

    const serviceContext = invoiceKind === "service"
      ? (copyExistingBilling ? copiedServiceContext
        : payload.drNumber || !payload.serviceLocationId ? await serviceContextForDr(payload.drNumber) : await serviceContextForLocation(payload.customerId, payload.serviceLocationId))
      : undefined;
    const customers = await getCustomers();
    const company = customers.find((c) => c.companyId === payload.customerId);
    if (!company)
      throw new Error(`Customer "${payload.customerId}" not found.`);
    if (!copyExistingBilling) assertNotBilledThroughAnother(company, customers);
    const companyName = company.companyName;
    const { address, tin } = billedPartyDetails(company, customers, serviceContext);

    const assignedPic = invoiceKind === "service" || (copyExistingBilling && !payload.assignedPicUserId) ? { assignedPicUserId: "", assignedPicName: "" } : await resolveInvoicePic(payload.assignedPicUserId);
    const createdAt = new Date().toISOString();
    // Columns M/N hold the technician. Service invoices: the explicitly chosen
    // Service Technician only — a linked DR's deliverer (often a trucking driver)
    // never fills or overrides it. Sales invoices: a linked DR's deliverer wins,
    // then the explicit technician, then the legacy `deliveredById` alias.
    const deliveredBy: DeliveredByResolution = invoiceKind === "service"
      ? {}
      : await resolveServiceInvoiceDeliveredBy(
          { drNumber: payload.drNumber, deliveredById: payload.assignedTechnicianUserId ?? payload.deliveredById },
          !isDraft,
        );
    const assignedTechnician = await resolveAssignedTechnician(payload);
    if (invoiceKind === "service" && !isDraft && !assignedTechnician.assignedTechnicianUserId) throw new Error(SERVICE_TECHNICIAN_REQUIRED);
    const technicianId = deliveredBy.deliveredById || assignedTechnician.assignedTechnicianUserId || "";
    const technicianName = deliveredBy.deliveredById
      ? deliveredBy.deliveredByName || assignedTechnician.assignedTechnicianName || ""
      : assignedTechnician.assignedTechnicianName || deliveredBy.deliveredByName || "";
    const deliveryPic = invoiceKind === "sales" ? assignedPic : { assignedPicUserId: technicianId, assignedPicName: technicianName };
    const references = await resolveInvoiceReferences(payload);
    // Corrected copies preserve historical billing in a draft; editing/finalizing
    // that draft uses the same billing validation as any other invoice.
    const billing = copyExistingBilling && isDraft
      ? { billingMode: payload.billingMode ?? (payload.contractId ? "PMS_CONTRACT" : "REGULAR"), contractId: payload.contractId || "", manualCategories: payload.manualCategories ?? [] }
      : validateBilling({ ...payload, customerId: serviceOwnerCompanyId(serviceContext) ?? payload.customerId, salesOrderId: references.salesOrderId }, payload.contractId ? (await getContracts()).find(contract => contract.id === payload.contractId) : undefined);
    if (references.salesOrderId) {
      const order = await getOrderDetail(references.salesOrderId);
      if (order.order.customerId !== (serviceOwnerCompanyId(serviceContext) ?? payload.customerId)) {
        throw new Error("The selected Sales Order belongs to a different customer.");
      }
    }
    let discountData = resolveDiscount(payload.items, payload.discountSettings, references.salesOrderId ? await getOrderDetail(references.salesOrderId) : undefined);
    hydrateInvoiceDiscount(payload.items, discountData);
    // A corrected copy replaces an invoice already counted; its original is cancelled right after.
    if (references.salesOrderId && !copyExistingBilling) await assertSalesOrderBillable(references.salesOrderId, invoiceNo, payload.items, discountData?.discountAmount, false);
    if (invoicePrintItems(payload.items, serviceContext).length > TEMPLATE_ITEM_END_ROW - TEMPLATE_ITEM_START_ROW + 1) throw new InvoiceBillingError("Too many invoice lines, including the service location notation.");
    // A corrected copy re-saves lines the original invoice already carried, so they stay valid.
    const catalogReferences = await itemCatalogReferences(payload.items, copyExistingBilling ? new Set(payload.items.flatMap((item) => (item.productId ? [item.productId] : []))) : undefined);
    if (!pg && catalogReferences.some((entry) => entry.productId)) await ensureServiceInvoiceItemCatalogHeaders(sheets, spreadsheetId);
    const headerRow = [
      invoiceNo,
      payload.date,
      payload.customerId,
      payload.preparedBy || "",
      userId,
      createdAt,
      userId,
      createdAt,
      payload.status || "created",
      "",
      billing.contractId,
      payload.drNumber?.toString() || "",
      technicianId, // M: AssignedTechnicianUserId
      technicianName, // N: AssignedTechnicianName
      "", // O: ServiceReportId (written by the Service Report link)
      "", // P: ServiceReportStatus
      references.poNo, // Q: PONumber
      references.trNo, // R: TRNumber
      references.salesOrderId || "", // S: direct SalesOrderId
      JSON.stringify({ serviceContext, ...(invoiceKind === "sales" ? assignedPic : {}), discountData, withholdingApplied: payload.withholdingApplied === true, billingMode: billing.billingMode, manualCategories: billing.manualCategories }), // T: metadata
      payload.referenceMode || "SALES_ORDER", // U: ReferenceMode
    ];
    if (headerRow.length !== SERVICE_INVOICES_HEADERS.length) {
      throw new Error("ServiceInvoices row width does not match the A:U schema.");
    }
    const itemRows = payload.items.map((item, index) => [
      invoiceNo,
      normalizeDescription(item.description),
      item.quantity,
      item.unitPrice,
      (item.quantity || 0) * (item.unitPrice || 0),
      catalogReferences[index].productId,
      catalogReferences[index].categoryId,
    ]);
    let trackerAssignmentOutcome: ServiceInvoiceResponse["trackerAssignmentOutcome"];
    let trackerAssignmentWarning: string | undefined;
    if (pg) {
      // An outdated PO/TR copy on the linked DR is corrected with the save (resolveDeliveryReceiptReferences is read-only here).
      if (payload.drNumber !== undefined && payload.drNumber !== null && references.salesOrderId) {
        await txQuery(
          `update aic.delivery_receipts set po_number = nullif($2, ''), sales_order_no = nullif($3, '')
           where dr_number = $1 and (po_number is distinct from nullif($2, '') or sales_order_no is distinct from nullif($3, ''))`,
          [payload.drNumber, references.poNo, references.trNo],
        );
      }
      await insertInvoice(headerRow, itemRows);
      if (invoiceKind === "service" && !isDraft) {
        trackerAssignmentOutcome = await commitDocumentWithHandover(
          { sheet: "ServiceInvoices", row: headerRow },
          { documentType: "service_invoice", documentNumber: invoiceNo, customerName: companyName,
            assignedToId: technicianId, assignedToName: technicianName, assignedBy: userId,
            assignedByName: payload.preparedBy || userId },
        );
      }
    } else {
    const headerResponse = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${SERVICE_INVOICES_SHEET}!A1:U1`,
    });
    const actualHeaders = (headerResponse.data.values?.[0] || []).map((value) => String(value ?? "").trim());
    if (SERVICE_INVOICES_HEADERS.some((expected, index) => actualHeaders[index] !== expected)) {
      throw new Error("ServiceInvoices headers do not match the expected A:U columns. Invoice was not saved.");
    }
    let appendedRow: number;
    if (invoiceKind === "service" && !isDraft) {
      trackerAssignmentOutcome = await commitDocumentWithHandover(
        { sheet: "ServiceInvoices", row: headerRow },
        { documentType: "service_invoice", documentNumber: invoiceNo, customerName: companyName,
          assignedToId: technicianId, assignedToName: technicianName, assignedBy: userId,
          assignedByName: payload.preparedBy || userId },
      );
      appendedRow = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
    } else {
      const appendResponse = await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: SERVICE_INVOICES_APPEND_RANGE,
        valueInputOption: "USER_ENTERED",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: [headerRow] },
      });
      appendedRow = appendedRowNumber(appendResponse.data.updates?.updatedRange, SERVICE_INVOICES_SHEET, "U", 1);
    }
    const savedRow = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${SERVICE_INVOICES_SHEET}!A${appendedRow}:U${appendedRow}`,
    });
    if (String(savedRow.data.values?.[0]?.[0] ?? "").trim() !== invoiceNo) {
      throw new Error(`ServiceInvoices row ${appendedRow} could not be verified in column A. Invoice items were not saved.`);
    }

    if (itemRows.length > 0) {
      const itemsAppendResponse = await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: SERVICE_INVOICE_ITEMS_APPEND_RANGE,
        valueInputOption: "USER_ENTERED",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: itemRows },
      });
      appendedRowNumber(itemsAppendResponse.data.updates?.updatedRange, SERVICE_INVOICE_ITEMS_SHEET, "G", itemRows.length);
    }
    }

    if (references.salesOrderId) {
      const allocations = await syncSalesOrderInvoiceDiscounts(await getOrderDetail(references.salesOrderId));
      discountData = allocations[invoiceNo] ?? discountData;
      hydrateInvoiceDiscount(payload.items, discountData);
    }
    if (invoiceKind === "sales" && !isDraft && deliveryPic.assignedPicUserId) {
      try {
        const assign = () => ensureAutomaticDocumentHandover({
          documentType: (invoiceKind === "sales" ? "sales_invoice" : "service_invoice"),
          documentNumber: invoiceNo,
          customerName: companyName,
          assignedToId: deliveryPic.assignedPicUserId,
          assignedToName: deliveryPic.assignedPicName,
          assignedBy: userId,
          assignedByName: payload.preparedBy || userId,
          notes: "Automatically assigned from Service Invoice",
        });
        // A failing handover rolls back only itself (savepoint); the invoice stays saved.
        const assignment = pg ? await inTransaction(currentActor() ?? userId, assign) : await assign();
        trackerAssignmentOutcome = assignment.outcome;
        if (assignment.outcome === "already_returned") {
          trackerAssignmentWarning = "The existing Document Tracker assignment was returned and requires manual review.";
        }
      } catch (error) {
        trackerAssignmentWarning = `Service Invoice was saved, but Document Tracker assignment failed: ${error instanceof Error ? error.message : "unknown error"}`;
      }

    }

    return {
      success: true,
      invoiceKind,
      ...(invoiceKind === "sales" ? assignedPic : {}),
      invoiceNo,
      companyName,
      address,
      tin,
      date: payload.date,
      preparedBy: payload.preparedBy || "",
      serviceContext,
      items: payload.items,
      discountSettings: discountData.discountSettings,
      discountAmount: discountData.discountAmount,
      withholdingApplied: payload.withholdingApplied === true,
      status: payload.status || "created",

      contractId: payload.contractId,
      drNumber: payload.drNumber ?? undefined,
      poNo: references.poNo || undefined,
      trNo: references.trNo || undefined,
      salesOrderId: references.salesOrderId || undefined,
      referenceMode: payload.referenceMode || "SALES_ORDER",
      assignedTechnicianUserId: technicianId || undefined,
      assignedTechnicianName: technicianName || undefined,
      trackerAssignmentOutcome,
      trackerAssignmentWarning,
    };
  } catch (error) {
    console.error("Failed to process service invoice:", error);
    throw error;
  }
}



/** Category-only update: preserve invoice money, PDF links and completion history. */
async function updateServiceInvoiceCategory(invoiceNo: string, value: unknown, userId: string): Promise<void> {
  const manualCategories = invoiceKind === "sales" ? validateSalesInvoiceCategories(value) : validateManualCategories(value);
  const pg = isPostgresBackend();
  return inInvoiceTx(userId, async () => {
  let sheets!: Awaited<ReturnType<typeof getSheetsClient>>;
  let spreadsheetId = "";
  let rowNumber = 0;
  let row: string[];
  if (pg) {
    const found = await readInvoiceRow(invoiceNo);
    if (!found) throw new Error("Invoice not found.");
    row = found;
  } else {
    sheets = await getSheetsClient();
    spreadsheetId = await getDatabaseSpreadsheetId();
    rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
    if (rowNumber <= 1) throw new Error("Invoice not found.");
    const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:U${rowNumber}` });
    row = response.data.values?.[0] ?? [];
  }
  if (["cancelled", "void", "deleted"].includes(String(row[8]))) throw new Error("This Service Invoice can no longer be edited.");
  const dr = String(row[11] ?? "").trim();
  const orderId = dr ? (await resolveDeliveryReceiptReferences(Number(dr))).salesOrderId : String(row[18] ?? "").trim();
  const automatic = orderId ? (await readSalesOrderById(orderId)) ? (await getOrderDetail(orderId)).category : "Uncategorized" : row[10] ? "PMS" : "Uncategorized";
  if (invoiceKind === "service" && automatic && automatic !== "Uncategorized") throw new Error("Invoice category is automatically assigned by its Sales Order or PMS contract.");
  if (row[20] === "TR_NUMBER" && !manualCategories.length) throw new Error("Invalid invoice category selection: select a category before saving a legacy invoice.");
  if (pg) {
    await writeInvoiceCells(invoiceNo, { ManualCompletionData: JSON.stringify({ ...parseManualCompletionData(row[19]), manualCategories }), UpdatedBy: userId, UpdatedAt: new Date().toISOString() });
    return;
  }
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data: [
    { range: `${SERVICE_INVOICES_SHEET}!T${rowNumber}`, values: [[JSON.stringify({ ...parseManualCompletionData(row[19]), manualCategories })]] },
    { range: `${SERVICE_INVOICES_SHEET}!G${rowNumber}:H${rowNumber}`, values: [[userId, new Date().toISOString()]] },
  ] } });
  });
}

/** A paper invoice can only be replaced before any payment is recorded. */
function assertReplaceableStatus(status: string): void {
  if (status !== "created") throw new Error("Only an unpaid, created Service Invoice can be cancelled and replaced.");
}

async function cancelAndCreateCorrectedServiceInvoice(invoiceNo: string, userId: string, reason: string): Promise<string> {
  if (isPostgresBackend()) return inInvoiceTx(userId, () => cancelAndCreateCorrectedPg(invoiceNo, userId, reason));
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
  if (rowNumber <= 1) throw new Error(`Invoice "${invoiceNo}" not found.`);
  const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:U${rowNumber}` });
  const row = response.data.values?.[0] || [];
  const metadata = parseManualCompletionData(row[19]);
  if (metadata.replacementInvoiceNo) return metadata.replacementInvoiceNo;
  assertReplaceableStatus(String(row[8] ?? "").trim());
  assertUnpaid(String(row[8]), metadata);
  const statusReason = requireStatusReason(reason);

  // Recover a draft left by an interrupted request before creating another one.
  const all = await sheets.spreadsheets.values.get({ spreadsheetId, range: SERVICE_INVOICES_RANGE });
  const existing = (all.data.values || []).find((candidate) => parseManualCompletionData(candidate[19]).replacesInvoiceNo === invoiceNo);
  let replacementNo = String(existing?.[0] ?? "").trim();
  if (!replacementNo) {
    const itemRows = await findInvoiceItemRows(sheets, spreadsheetId, invoiceNo);
    const copiedItems = itemRows.map(({ rowData }) => ({ description: String(rowData[1] ?? ""), quantity: Number(rowData[2]) || 0, unitPrice: Number(rowData[3]) || 0, productId: String(rowData[5] ?? "") || undefined, productCategoryId: String(rowData[6] ?? "") || undefined }));
    hydrateInvoiceDiscount(copiedItems, invoiceDiscountSnapshot(metadata.discountData));
    // A center billed through a registered company is re-billed to that company; the center becomes the service location.
    const companies = await getCompanies();
    const originalCustomer = companies.find((c) => c.companyId === String(row[2] ?? ""));
    const registered = originalCustomer?.billingCompanyId ? companies.find((c) => c.companyId === originalCustomer.billingCompanyId) : undefined;
    const copiedContext = registered && originalCustomer
      ? { version: 1 as const, serviceCompanyId: originalCustomer.companyId, serviceCompanyName: originalCustomer.companyName, ...metadata.serviceContext }
      : metadata.serviceContext;
    const replacement = await processServiceInvoice({
      invoiceNo: "", status: "draft", date: String(row[1] ?? ""),
      customerId: registered?.companyId ?? String(row[2] ?? ""), preparedBy: String(row[3] ?? ""),
      items: copiedItems,
      contractId: String(row[10] ?? ""), drNumber: Number(row[11]) || undefined,
      billingMode: metadata.billingMode ?? (row[10] ? "PMS_CONTRACT" : "REGULAR"),
      manualCategories: metadata.manualCategories,
      assignedPicUserId: metadata.assignedPicUserId,
      assignedTechnicianUserId: String(row[12] ?? "") || undefined,
      referenceMode: row[20] === "TR_NUMBER" ? "TR_NUMBER" : "SALES_ORDER",
      discountSettings: invoiceDiscountSnapshot(metadata.discountData)?.discountSettings,
      // A corrected copy starts without withholding tax unless the original explicitly had it: invoices saved before the option existed have no value and must not carry it over.
      withholdingApplied: metadata.withholdingApplied === true,
      poNo: String(row[16] ?? ""), trNo: String(row[17] ?? ""), salesOrderId: String(row[18] ?? "") || undefined,
    }, userId, true, copiedContext);
    replacementNo = replacement.invoiceNo;
  }
  const replacementRowNumber = await findInvoiceRow(sheets, spreadsheetId, replacementNo);
  const replacementRow = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICES_SHEET}!T${replacementRowNumber}` });
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "USER_ENTERED", data: [
    { range: `${SERVICE_INVOICES_SHEET}!T${replacementRowNumber}`, values: [[JSON.stringify({ ...parseManualCompletionData(replacementRow.data.values?.[0]?.[0]), manualCategories: metadata.manualCategories, replacesInvoiceNo: invoiceNo })]] },
    { range: `${SERVICE_INVOICES_SHEET}!G${rowNumber}:I${rowNumber}`, values: [[userId, new Date().toISOString(), "cancelled"]] },
    { range: `${SERVICE_INVOICES_SHEET}!T${rowNumber}`, values: [[JSON.stringify({ ...metadata, replacementInvoiceNo: replacementNo, statusReason, statusHistory: [...(Array.isArray(metadata.statusHistory) ? metadata.statusHistory : []), { status: "cancelled", reason: statusReason, changedBy: userId, changedAt: new Date().toISOString() }] })]] },
  ] } });
  return replacementNo;
}

/** PostgreSQL: the original is cancelled and linked to a draft copy in one transaction; a repeat returns the same copy. */
async function cancelAndCreateCorrectedPg(invoiceNo: string, userId: string, reason: string): Promise<string> {
  const row = await readInvoiceRow(invoiceNo);
  if (!row) throw new Error(`Invoice "${invoiceNo}" not found.`);
  const metadata = parseManualCompletionData(row[19]);
  if (metadata.replacementInvoiceNo) return metadata.replacementInvoiceNo;
  assertReplaceableStatus(String(row[8] ?? "").trim());
  assertUnpaid(String(row[8]), metadata);
  const statusReason = requireStatusReason(reason);
  // Recover a draft left by an interrupted request before creating another one.
  const existing = (await sheetRowsForRange(SERVICE_INVOICES_RANGE)).find((candidate) => parseManualCompletionData(candidate[19]).replacesInvoiceNo === invoiceNo);
  let replacementNo = String(existing?.[0] ?? "").trim();
  if (!replacementNo) {
    const copiedItems = (await readInvoiceItemValues(invoiceNo)).map((rowData) => ({ description: String(rowData[1] ?? ""), quantity: Number(rowData[2]) || 0, unitPrice: Number(rowData[3]) || 0, productId: String(rowData[5] ?? "") || undefined, productCategoryId: String(rowData[6] ?? "") || undefined }));
    hydrateInvoiceDiscount(copiedItems, invoiceDiscountSnapshot(metadata.discountData));
    const replacement = await processServiceInvoice({
      invoiceNo: "", status: "draft", date: String(row[1] ?? ""),
      customerId: String(row[2] ?? ""), preparedBy: String(row[3] ?? ""),
      items: copiedItems,
      contractId: String(row[10] ?? ""), drNumber: Number(row[11]) || undefined,
      billingMode: metadata.billingMode ?? (row[10] ? "PMS_CONTRACT" : "REGULAR"),
      manualCategories: metadata.manualCategories,
      assignedPicUserId: metadata.assignedPicUserId,
      assignedTechnicianUserId: String(row[12] ?? "") || undefined,
      referenceMode: row[20] === "TR_NUMBER" ? "TR_NUMBER" : "SALES_ORDER",
      discountSettings: invoiceDiscountSnapshot(metadata.discountData)?.discountSettings,
      poNo: String(row[16] ?? ""), trNo: String(row[17] ?? ""), salesOrderId: String(row[18] ?? "") || undefined,
    }, userId, true, metadata.serviceContext);
    replacementNo = replacement.invoiceNo;
  }
  const replacementRow = await readInvoiceRow(replacementNo);
  const changedAt = new Date().toISOString();
  await writeInvoiceCells(replacementNo, { ManualCompletionData: JSON.stringify({ ...parseManualCompletionData(replacementRow?.[19]), manualCategories: metadata.manualCategories, replacesInvoiceNo: invoiceNo }) });
  await writeInvoiceCells(invoiceNo, {
    UpdatedBy: userId, UpdatedAt: changedAt, Status: "cancelled",
    ManualCompletionData: JSON.stringify({ ...metadata, replacementInvoiceNo: replacementNo, statusReason, statusHistory: [...(Array.isArray(metadata.statusHistory) ? metadata.statusHistory : []), { status: "cancelled", reason: statusReason, changedBy: userId, changedAt }] }),
  });
  return replacementNo;
}

/** Updates an existing service invoice header and its items. */
async function updateServiceInvoice(
  invoiceNo: string,
  payload: UpdateServiceInvoicePayload,
  userId = "",
): Promise<ServiceInvoiceSummary> {
  if (!isPostgresBackend()) return updateServiceInvoiceImpl(invoiceNo, payload, userId);
  // One transaction under the invoices lock: the edit, a draft's promotion to its paper number, the lines,
  // the handover and the discount allocation commit together or not at all.
  return inTransaction(currentActor() ?? userId, async () => {
    await takeInvoiceLock();
    return updateServiceInvoiceImpl(invoiceNo, payload, userId);
  });
}

/** The item rows (A:G) of one invoice, on either backend. */
async function readInvoiceItemValues(invoiceNo: string, sheets?: Awaited<ReturnType<typeof getSheetsClient>>, spreadsheetId = ""): Promise<string[][]> {
  if (isPostgresBackend()) return (await sheetRowsForRange(SERVICE_INVOICE_ITEMS_RANGE)).filter((row) => String(row[0] ?? "").trim() === invoiceNo.trim());
  return (await findInvoiceItemRows(sheets!, spreadsheetId, invoiceNo)).map(({ rowData }) => rowData);
}

async function updateServiceInvoiceImpl(
  invoiceNo: string,
  payload: UpdateServiceInvoicePayload,
  userId: string,
): Promise<ServiceInvoiceSummary> {
  const pg = isPostgresBackend();
  try {
    if (payload.manualCategories !== undefined) validateManualCategories(payload.manualCategories);
    let sheets!: Awaited<ReturnType<typeof getSheetsClient>>;
    let spreadsheetId = "";
    let rowNumber = 0;
    let currentRow: string[];
    if (pg) {
      const row = await readInvoiceRow(invoiceNo);
      if (!row) throw new Error(`Invoice "${invoiceNo}" not found.`);
      currentRow = row;
    } else {
      sheets = await getSheetsClient();
      spreadsheetId = await getDatabaseSpreadsheetId();
      rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
      if (rowNumber <= 1) throw new Error(`Invoice "${invoiceNo}" not found.`);
      const currentResponse = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:U${rowNumber}`,
      });
      currentRow = currentResponse.data.values?.[0] || [];
    }
    const oldStatus = String(currentRow[8] ?? "created").trim();
    const currentMetadata = parseManualCompletionData(currentRow[19]);
    const assignedPic = invoiceKind === "sales" ? await resolveInvoicePic(payload.assignedPicUserId ?? currentMetadata.assignedPicUserId) : { assignedPicUserId: "", assignedPicName: "" };
    const newStatus = payload.status ?? (oldStatus === "paid" ? "created" : oldStatus);
    if (!["draft", "created", "void"].includes(newStatus)) throw new Error("Invalid invoice status.");
    if (newStatus === "void" || (newStatus === "draft" && oldStatus !== "draft")) assertUnpaid(oldStatus, currentMetadata);
    const statusReason = newStatus === "void" ? requireStatusReason(payload.statusReason) : currentMetadata.statusReason;
    const heldProductIds = payload.items ? new Set((await readInvoiceItemValues(invoiceNo, sheets, spreadsheetId)).map((rowData) => String(rowData[5] ?? "").trim()).filter(Boolean)) : undefined;
    const catalogReferences = payload.items ? await itemCatalogReferences(payload.items, heldProductIds) : undefined;
    if (!pg && catalogReferences?.some((entry) => entry.productId)) await ensureServiceInvoiceItemCatalogHeaders(sheets, spreadsheetId);
    if (oldStatus === "cancelled" || oldStatus === "void" || oldStatus === "deleted") throw new Error("This Service Invoice can no longer be edited.");
    if (newStatus === "cancelled") throw new Error("Use Cancel and create corrected copy to cancel a Service Invoice.");
    if (parseManualCompletionData(currentRow[19]).replacesInvoiceNo && !["draft", "created", "void"].includes(newStatus)) throw new Error("A corrected copy must be finalized as created before payment.");

    const isFinal = newStatus !== "draft";
    const updatedAt = new Date().toISOString();

    // A draft uses a DRAFT-* placeholder as its invoice number. When it is
    // promoted to a real status (draft -> created/paid/etc.), assign a new
    // sequential invoice number now so the finalized invoice has one.
    let effectiveInvoiceNo = invoiceNo;
    if (invoiceNo.startsWith("DRAFT-") && newStatus !== "draft") {
      const requestedNo = String(payload.invoiceNo ?? "").trim();
      if (!requestedNo || requestedNo.startsWith("DRAFT-")) throw new InvoiceBillingError("Enter the invoice number from the physical form.");
      const taken = pg ? ((await readInvoiceRow(requestedNo)) ? 2 : 0) : await findInvoiceRow(sheets, spreadsheetId, requestedNo);
      if (taken > 1) throw new InvoiceBillingError(`Invoice No. "${requestedNo}" already exists.`);
      effectiveInvoiceNo = requestedNo;
    }

    const requestedDrNumber = payload.drNumber !== undefined
      ? payload.drNumber
      : (String(currentRow[11] ?? "").trim() ? parseInt(String(currentRow[11]), 10) : undefined);
    const linkedDrNumber = typeof requestedDrNumber === "number" && !isNaN(requestedDrNumber)
      ? requestedDrNumber
      : undefined;
    const serviceContext = invoiceKind === "service" && currentMetadata.serviceContext
      ? (linkedDrNumber === Number(currentRow[11]) ? currentMetadata.serviceContext : await serviceContextForDr(linkedDrNumber)) : undefined;
    if (serviceContext && payload.customerId && payload.customerId !== String(currentRow[2])) {
      const customers = await getCustomers();
      const chosen = customers.find(c => c.companyId === payload.customerId && c.status === "active");
      if (!chosen) throw new InvoiceBillingError("Choose an active billing customer.");
      assertNotBilledThroughAnother(chosen, customers);
    }
    const references = await resolveInvoiceReferences({
      drNumber: linkedDrNumber,
      referenceMode: payload.referenceMode ?? (currentRow[20] === "TR_NUMBER" ? "TR_NUMBER" : "SALES_ORDER"),
      salesOrderId: linkedDrNumber === undefined
        ? (payload.salesOrderId !== undefined ? payload.salesOrderId : String(currentRow[18] ?? "").trim())
        : undefined,
      poNo: payload.poNo !== undefined ? payload.poNo : String(currentRow[16] ?? "").trim(),
      trNo: payload.trNo !== undefined ? payload.trNo : String(currentRow[17] ?? "").trim(),
    });
    if (references.salesOrderId) {
      const order = await getOrderDetail(references.salesOrderId);
      const customerId = payload.customerId ?? String(currentRow[2] ?? "").trim();
      if (order.order.customerId !== (serviceOwnerCompanyId(serviceContext) ?? customerId)) {
        throw new Error("The selected Sales Order belongs to a different customer.");
      }
    }
    if (!currentMetadata.serviceContext && payload.items?.some(item => item.includedInPackage)) throw new InvoiceBillingError("Package presentation is available for new invoices only.");
    if (payload.items) validateInvoiceItems(payload.items, newStatus === "draft");
    const discountItems = payload.items ?? (await readInvoiceItemValues(invoiceNo, sheets, spreadsheetId)).map((rowData) => ({ description: String(rowData[1] ?? ""), quantity: Number(rowData[2]) || 0, unitPrice: Number(rowData[3]) || 0, productId: String(rowData[5] ?? "") || undefined }));
    if (serviceContext && invoicePrintItems(discountItems, serviceContext).length > TEMPLATE_ITEM_END_ROW - TEMPLATE_ITEM_START_ROW + 1) throw new InvoiceBillingError("Too many invoice lines, including the service location notation.");
    const contractId = payload.contractId ?? String(currentRow[10] ?? "").trim();
    const billingMode = payload.billingMode ?? currentMetadata.billingMode ?? (contractId ? "PMS_CONTRACT" : "REGULAR");
    const billing = newStatus === "void"
      ? { billingMode: currentMetadata.billingMode ?? (currentRow[10] ? "PMS_CONTRACT" as const : "REGULAR" as const), contractId: String(currentRow[10] ?? ""), manualCategories: currentMetadata.manualCategories ?? [] }
      : validateBilling({ date: payload.date ?? String(currentRow[1] ?? "").trim(), billingMode, contractId, customerId: serviceOwnerCompanyId(serviceContext) ?? payload.customerId ?? String(currentRow[2] ?? ""), salesOrderId: references.salesOrderId, drNumber: linkedDrNumber, manualCategories: payload.manualCategories ?? currentMetadata.manualCategories, items: discountItems }, contractId ? (await getContracts()).find(contract => contract.id === contractId) : undefined, oldStatus !== "draft" && contractId === String(currentRow[10] ?? ""));
    const billingHistory = [...(currentMetadata.billingHistory ?? [])];
    if (billing.contractId !== String(currentRow[10] ?? "")) billingHistory.push({ fromContractId: String(currentRow[10] ?? ""), toContractId: billing.contractId, billingMode: billing.billingMode, changedBy: userId, changedAt: updatedAt });
    // Only drafts and created invoices can change it; invoices saved before the option existed keep withholding.
    const withholdingApplied = ["draft", "created"].includes(newStatus) && payload.withholdingApplied !== undefined ? payload.withholdingApplied : currentMetadata.withholdingApplied as boolean | undefined;
    const previousDiscount = invoiceDiscountSnapshot(currentMetadata.discountData);
    if (!payload.items) hydrateInvoiceDiscount(discountItems, previousDiscount);
    let discountData = ["draft", "created"].includes(newStatus)
      ? resolveDiscount(discountItems, payload.discountSettings ?? previousDiscount?.discountSettings, references.salesOrderId ? await getOrderDetail(references.salesOrderId) : undefined)
      : previousDiscount;
    if (payload.items && discountData) discountData = { ...discountData, itemDiscounts: payload.items.map((item, index) => ({ ...discountData!.itemDiscounts[index], includedInPackage: !!item.includedInPackage, discountAmount: item.includedInPackage ? 0 : discountData!.itemDiscounts[index]?.discountAmount ?? 0 })) };
    hydrateInvoiceDiscount(discountItems, discountData);
    if (references.salesOrderId && ["draft", "created"].includes(newStatus)) {
      await assertSalesOrderBillable(references.salesOrderId, invoiceNo, discountItems, discountData?.discountAmount, String(currentRow[18] ?? "").trim() === references.salesOrderId);
    }

    let deliveredBy: DeliveredByResolution;
    if (linkedDrNumber !== undefined && invoiceKind === "sales") {
      // Sales invoices: a linked DR always wins, even if a client submits another
      // user ID. Service invoices keep their explicit Service Technician.
      deliveredBy = await resolveServiceInvoiceDeliveredBy({ drNumber: linkedDrNumber }, isFinal);
    } else if (payload.assignedTechnicianUserId !== undefined || payload.deliveredById !== undefined) {
      // The explicit technician (or its legacy `deliveredById` alias) replaces the
      // stored value. No DR is linked here, so it decides alone. An explicitly
      // empty value clears M/N.
      const resolved = await resolveAssignedTechnician(payload);
      deliveredBy = {
        deliveredById: resolved.assignedTechnicianUserId,
        deliveredByName: resolved.assignedTechnicianName,
      };
    } else {
      deliveredBy = {
        deliveredById: String(currentRow[12] ?? "").trim() || undefined,
        deliveredByName: String(currentRow[13] ?? "").trim() || undefined,
      };
      
    }

    if (invoiceKind === "service" && isFinal && !deliveredBy.deliveredById) throw new Error(SERVICE_TECHNICIAN_REQUIRED);

    // M/N hold the assigned technician; O/P are owned by the Service Report link.
    const currentTechnicianId = String(currentRow[12] ?? "").trim() || "";
    const currentTechnicianName = String(currentRow[13] ?? "").trim() || "";
    const assignedTechnician = payload.assignedTechnicianUserId !== undefined || payload.deliveredById !== undefined
      ? await resolveAssignedTechnician(payload)
      : { assignedTechnicianUserId: currentTechnicianId, assignedTechnicianName: currentTechnicianName };
    // The values written to M/N: for sales a linked DR's technician wins; else the
    // explicit technician, else the stored value.
    const drOwnsTechnician = linkedDrNumber !== undefined && invoiceKind === "sales";
    const technicianIdForRow = drOwnsTechnician && deliveredBy.deliveredById
      ? deliveredBy.deliveredById
      : assignedTechnician.assignedTechnicianUserId || "";
    const technicianNameForRow = drOwnsTechnician && deliveredBy.deliveredById
      ? deliveredBy.deliveredByName || ""
      : assignedTechnician.assignedTechnicianName || "";
    const deliveryPic = invoiceKind === "sales" ? assignedPic : { assignedPicUserId: technicianIdForRow, assignedPicName: technicianNameForRow };
    const updatedRow = [
      effectiveInvoiceNo,
      payload.date ?? String(currentRow[1] ?? "").trim(),
      payload.customerId ?? String(currentRow[2] ?? "").trim(),
      payload.preparedBy ?? String(currentRow[3] ?? "").trim(),
      String(currentRow[4] ?? "").trim(),
      String(currentRow[5] ?? "").trim(),
      userId || String(currentRow[6] ?? "").trim(),
      updatedAt,
      payload.status ?? String(currentRow[8] ?? "created").trim(),
      String(currentRow[9] ?? "").trim(),
      billing.contractId,
      payload.drNumber !== undefined
        ? linkedDrNumber?.toString() || ""
        : String(currentRow[11] ?? "").trim(),
      technicianIdForRow, // M: AssignedTechnicianUserId
      technicianNameForRow, // N: AssignedTechnicianName
      String(currentRow[14] ?? "").trim(), // O: ServiceReportId (owned by the report link)
      String(currentRow[15] ?? "").trim(), // P: ServiceReportStatus
      references.poNo, // Q: PONumber
      references.trNo, // R: TRNumber
      references.salesOrderId || "", // S: direct SalesOrderId
      JSON.stringify({ ...currentMetadata, serviceContext, ...(invoiceKind === "sales" ? assignedPic : {}), billingMode: billing.billingMode, manualCategories: billing.manualCategories, billingHistory, discountData, withholdingApplied, paymentStatus: paymentStatusFor(oldStatus, currentMetadata), ...(newStatus === "void" ? { statusReason, statusHistory: [...(Array.isArray(currentMetadata.statusHistory) ? currentMetadata.statusHistory : []), { status: "void", reason: statusReason!, changedBy: userId, changedAt: updatedAt }] } : {}) }), // T: metadata
      payload.referenceMode ?? (currentRow[20] === "TR_NUMBER" ? "TR_NUMBER" : "SALES_ORDER"), // U: ReferenceMode
    ];

    let trackerAssignmentOutcome: ServiceInvoiceSummary["trackerAssignmentOutcome"];
    let trackerAssignmentWarning: string | undefined;
    const companies = await getCompanies().catch(() => []);
    const company = companies.find(c => c.companyId === updatedRow[2] || c.id === updatedRow[2]);
    const itemRowsFor = (no: string) => payload.items!.map((item, index) => [
      no,
      normalizeDescription(item.description),
      item.quantity,
      item.unitPrice,
      (item.quantity || 0) * (item.unitPrice || 0),
      catalogReferences![index].productId,
      catalogReferences![index].categoryId,
    ]);
    if (pg) {
      // A promotion renames the header, so the lines (no cascade) are lifted first and put back under the new number.
      const promoted = effectiveInvoiceNo !== invoiceNo;
      const carriedItems = promoted && !payload.items ? await readInvoiceItemValues(invoiceNo) : undefined;
      if (promoted) {
        await txQuery(`delete from ${INVOICE_ITEMS_TABLE} where invoice_no = $1`, [invoiceNo]);
        await txQuery(`update ${INVOICE_TABLE} set invoice_no = $2 where invoice_no = $1`, [invoiceNo, effectiveInvoiceNo]);
      }
      if (linkedDrNumber !== undefined && references.salesOrderId) {
        await txQuery(
          `update aic.delivery_receipts set po_number = nullif($2, ''), sales_order_no = nullif($3, '')
           where dr_number = $1 and (po_number is distinct from nullif($2, '') or sales_order_no is distinct from nullif($3, ''))`,
          [linkedDrNumber, references.poNo, references.trNo],
        );
      }
      await upsertSheetRows(SERVICE_INVOICES_SHEET, SERVICE_INVOICES_HEADERS, [await withResolvableReferences(updatedRow)]);
      if (payload.items) await replaceInvoiceItems(effectiveInvoiceNo, itemRowsFor(effectiveInvoiceNo));
      else if (carriedItems) await replaceInvoiceItems(effectiveInvoiceNo, carriedItems.map((row) => [effectiveInvoiceNo, row[1], row[2], row[3], row[4], row[5], row[6]]));
      if (invoiceKind === "service" && ["created", "paid"].includes(newStatus)) {
        trackerAssignmentOutcome = await commitDocumentWithHandover(
          { sheet: "ServiceInvoices", row: updatedRow },
          { documentType: "service_invoice", documentNumber: effectiveInvoiceNo, customerName: company?.companyName || updatedRow[2],
            assignedToId: technicianIdForRow, assignedToName: technicianNameForRow,
            assignedBy: userId, assignedByName: updatedRow[3] || userId },
        );
      }
      const replaces = parseManualCompletionData(currentRow[19]).replacesInvoiceNo;
      if (promoted && replaces) {
        const original = await readInvoiceRow(replaces);
        if (original) await writeInvoiceCells(replaces, { ManualCompletionData: JSON.stringify({ ...parseManualCompletionData(original[19]), replacementInvoiceNo: effectiveInvoiceNo }) });
      }
    } else {
    if (invoiceKind === "service" && ["created", "paid"].includes(newStatus)) {
      trackerAssignmentOutcome = await commitDocumentWithHandover(
        { sheet: "ServiceInvoices", row: updatedRow, rowNumber },
        { documentType: "service_invoice", documentNumber: effectiveInvoiceNo, customerName: company?.companyName || updatedRow[2],
          assignedToId: technicianIdForRow, assignedToName: technicianNameForRow,
          assignedBy: userId, assignedByName: updatedRow[3] || userId },
      );
    } else {
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:U${rowNumber}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [updatedRow] },
      });
    }

    // If a draft was promoted but items were not included in this update,
    // re-key the existing item rows so they point at the new invoice number
    // instead of the DRAFT-* placeholder.
    if (effectiveInvoiceNo !== invoiceNo && !payload.items) {
      const orphanItemRows = await findInvoiceItemRows(
        sheets,
        spreadsheetId,
        invoiceNo,
      );
      if (orphanItemRows.length > 0) {
        await sheets.spreadsheets.values.batchUpdate({
          spreadsheetId,
          requestBody: {
            valueInputOption: "USER_ENTERED",
            data: orphanItemRows.map((r) => ({
              range: `${SERVICE_INVOICE_ITEMS_SHEET}!A${r.rowNumber}`,
              values: [[effectiveInvoiceNo]],
            })),
          },
        });
      }
    }

    if (payload.items) {
      const existingItemRows = await findInvoiceItemRows(
        sheets,
        spreadsheetId,
        invoiceNo,
      );
      const itemRows = payload.items.map((item, index) => [
        effectiveInvoiceNo,
        normalizeDescription(item.description),
        item.quantity,
        item.unitPrice,
        (item.quantity || 0) * (item.unitPrice || 0),
        catalogReferences![index].productId,
        catalogReferences![index].categoryId,
      ]);
      await replaceChildRowsInPlace({ sheets, spreadsheetId, sheetName: SERVICE_INVOICE_ITEMS_SHEET, columnCount: 7, existingRows: existingItemRows, values: itemRows });
    }
    const replacesInvoiceNo = parseManualCompletionData(currentRow[19]).replacesInvoiceNo;
    if (effectiveInvoiceNo !== invoiceNo && replacesInvoiceNo) {
      const originalRowNumber = await findInvoiceRow(sheets, spreadsheetId, replacesInvoiceNo);
      if (originalRowNumber > 1) {
        const original = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICES_SHEET}!T${originalRowNumber}` });
        await sheets.spreadsheets.values.update({ spreadsheetId, range: `${SERVICE_INVOICES_SHEET}!T${originalRowNumber}`, valueInputOption: "USER_ENTERED", requestBody: { values: [[JSON.stringify({ ...parseManualCompletionData(original.data.values?.[0]?.[0]), replacementInvoiceNo: effectiveInvoiceNo })]] } });
      }
    }
    }

    if (invoiceKind === "sales" && isFinal && deliveryPic.assignedPicUserId) {
      try {
        const assign = () => ensureAutomaticDocumentHandover({
          documentType: (invoiceKind === "sales" ? "sales_invoice" : "service_invoice"),
          documentNumber: effectiveInvoiceNo,
          customerName: company?.companyName || updatedRow[2],
          assignedToId: deliveryPic.assignedPicUserId,
          assignedToName: deliveryPic.assignedPicName,
          assignedBy: userId,
          assignedByName: updatedRow[3] || userId,
          notes: "Automatically assigned from Service Invoice",
        });
        // A failing handover rolls back only itself (savepoint); the invoice stays saved.
        const assignment = pg ? await inTransaction(currentActor() ?? userId, assign) : await assign();
        trackerAssignmentOutcome = assignment.outcome;
      } catch (error) {
        console.error("Service Invoice was updated but Document Tracker assignment failed:", error);
        trackerAssignmentWarning = `Service Invoice was updated, but Document Tracker assignment failed: ${error instanceof Error ? error.message : "unknown error"}`;
      }
    }
    let finalDiscount = discountData;
    if (references.salesOrderId && ["draft", "created"].includes(newStatus)) {
      const allocations = await syncSalesOrderInvoiceDiscounts(await getOrderDetail(references.salesOrderId));
      finalDiscount = allocations[effectiveInvoiceNo] ?? discountData;
      hydrateInvoiceDiscount(discountItems, finalDiscount);
    }

    return {
      invoiceKind,
      ...(invoiceKind === "sales" ? assignedPic : {}),
      serviceContext,
      invoiceNo: effectiveInvoiceNo,
      date: updatedRow[1],
      customerId: updatedRow[2],
      companyName: company?.companyName || updatedRow[2],
      preparedBy: updatedRow[3],
      createdBy: String(updatedRow[4] ?? "").trim() || undefined,
      createdAt: updatedRow[5],
      updatedBy: String(updatedRow[6] ?? "").trim() || undefined,
      updatedAt: updatedRow[7] || undefined,
      status: updatedRow[8],
      paymentStatus: paymentStatusFor(String(updatedRow[8]), parseManualCompletionData(updatedRow[19])),
      scannedFileLink: parseManualCompletionData(updatedRow[19]).scannedFileLink,
      scannedStatus: parseManualCompletionData(updatedRow[19]).scannedFileLink ? "scanned" : "not_scanned",
      statusReason: parseManualCompletionData(updatedRow[19]).statusReason,
      driveFileLink: String(updatedRow[9] ?? "").trim() || undefined,
      contractId: String(updatedRow[10] ?? "").trim() || undefined,
      drNumber: updatedRow[11]
        ? parseInt(String(updatedRow[11]), 10) || undefined
        : undefined,
      poNo: references.poNo || undefined,
      trNo: references.trNo || undefined,
      salesOrderId: references.salesOrderId || undefined,
      referenceMode: updatedRow[20] === "TR_NUMBER" ? "TR_NUMBER" : "SALES_ORDER",
      manualCompletionStatus: parseManualCompletionData(updatedRow[19]).status,
      manualCompletionDate: parseManualCompletionData(updatedRow[19]).completionDate,
      manualCompletionTechnicianId: parseManualCompletionData(updatedRow[19]).technicianId,
      manualCompletionTechnicianName: parseManualCompletionData(updatedRow[19]).technicianName,
      manualCompletionNotes: parseManualCompletionData(updatedRow[19]).notes,
      manualCompletionFulfillmentIds: parseManualCompletionData(updatedRow[19]).fulfillmentIds,
      replacesInvoiceNo: parseManualCompletionData(updatedRow[19]).replacesInvoiceNo,
      replacementInvoiceNo: parseManualCompletionData(updatedRow[19]).replacementInvoiceNo,
      assignedTechnicianUserId: technicianIdForRow || undefined,
      assignedTechnicianName: technicianNameForRow || undefined,
      trackerAssignmentOutcome,
      trackerAssignmentWarning,
      items: discountItems,
      discountSettings: finalDiscount?.discountSettings,
      discountAmount: finalDiscount?.discountAmount,
      withholdingApplied,
    };
  } catch (error) {
    console.error("Failed to update service invoice:", error);
    throw error;
  }
}

/** Ensures the tracker entry after a finalized Service Invoice PDF is saved. */
async function ensureServiceInvoiceDocumentTrackerAssignment(
  invoiceNo: string,
  assignedBy: string,
  assignedByName: string,
): Promise<NonNullable<ServiceInvoiceResponse["trackerAssignmentOutcome"]>> {
  let row: string[];
  if (isPostgresBackend()) {
    const found = await readInvoiceRow(invoiceNo);
    if (!found) throw new Error(`Invoice "${invoiceNo}" not found.`);
    row = found;
  } else {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();
    const rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
    if (rowNumber <= 1) throw new Error(`Invoice "${invoiceNo}" not found.`);
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:U${rowNumber}`,
    });
    row = response.data.values?.[0] || [];
  }
  const status = String(row[8] ?? "").trim();
  const assignedPic = parseManualCompletionData(row[19]);
  const technicianId = invoiceKind === "sales" ? assignedPic.assignedPicUserId : String(row[12] ?? "").trim();
  const technicianName = invoiceKind === "sales" ? assignedPic.assignedPicName : String(row[13] ?? "").trim();
  if (status === "draft" || !technicianId || !technicianName) return "unassigned";
  const companyId = String(row[2] ?? "").trim();
  const companies = await getCompanies().catch(() => []);
  const companyName = companies.find((company) => company.companyId === companyId || company.id === companyId)?.companyName || companyId;
  const outcome = await ensureAutomaticDocumentHandover({
    documentType: (invoiceKind === "sales" ? "sales_invoice" : "service_invoice"),
    documentNumber: String(row[0] ?? invoiceNo).trim(),
    customerName: companyName,
    assignedToId: technicianId,
    assignedToName: technicianName,
    assignedBy,
    assignedByName,
    notes: "Automatically assigned from Service Invoice",
  });
  return outcome.outcome;
}

/** Soft-deletes a service invoice by setting its status to "deleted". */
async function deleteServiceInvoice(invoiceNo: string): Promise<void> {
  if (isPostgresBackend()) {
    try {
      await inTransaction(currentActor() ?? "invoice-delete", async () => {
        await takeInvoiceLock();
        const currentRow = await readInvoiceRow(invoiceNo);
        if (!currentRow) throw new Error(`Invoice "${invoiceNo}" not found.`);
        if (String(currentRow[8] ?? "") === "cancelled" || parseManualCompletionData(currentRow[19]).replacesInvoiceNo) throw new Error("Invoice history cannot be deleted.");
        assertUnpaid(String(currentRow[8]), parseManualCompletionData(currentRow[19]));
        await writeInvoiceCells(invoiceNo, { Status: "deleted" });
      });
    } catch (error) {
      console.error("Failed to delete service invoice:", error);
      throw error;
    }
    return;
  }
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    const rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
    if (rowNumber <= 1) throw new Error(`Invoice "${invoiceNo}" not found.`);

    const currentResponse = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:U${rowNumber}`,
    });
    const currentRow = currentResponse.data.values?.[0] || [];
    if (String(currentRow[8] ?? "") === "cancelled" || parseManualCompletionData(currentRow[19]).replacesInvoiceNo) throw new Error("Invoice history cannot be deleted.");
    assertUnpaid(String(currentRow[8]), parseManualCompletionData(currentRow[19]));
    const updatedRow = currentRow.slice(0, 12);
    while (updatedRow.length < 12) updatedRow.push("");
    updatedRow[8] = "deleted";

    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:L${rowNumber}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [updatedRow] },
    });
  } catch (error) {
    console.error("Failed to delete service invoice:", error);
    throw error;
  }
}

/** Populates template and exports PDF. */
async function populateAndExportServiceInvoiceFormPdf(
  invoiceNo: string,
): Promise<{ pdfBase64: string; printUrl: string }> {
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();

  const rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
  if (rowNumber <= 1) throw new Error(`Invoice "${invoiceNo}" not found.`);

  const invResponse = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:U${rowNumber}`,
  });
  const invRow = invResponse.data.values?.[0] || [];
  const date = String(invRow[1] ?? "").trim();
  const customerId = String(invRow[2] ?? "").trim();
  const preparedByHeader = String(invRow[3] ?? "").trim();
  const createdBy = String(invRow[4] ?? "").trim();
  const linkedDrNumber = parseInt(String(invRow[11] ?? ""), 10);
  const references = await resolveInvoiceReferences({
    drNumber: Number.isFinite(linkedDrNumber) ? linkedDrNumber : undefined,
    salesOrderId: String(invRow[18] ?? "").trim(),
    referenceMode: invRow[20] === "TR_NUMBER" ? "TR_NUMBER" : "SALES_ORDER",
    poNo: String(invRow[16] ?? "").trim(),
    trNo: String(invRow[17] ?? "").trim(),
  });

  const itemRowsData = await findInvoiceItemRows(
    sheets,
    spreadsheetId,
    invoiceNo,
  );
  const items: ServiceInvoiceItem[] = itemRowsData.map(({ rowData }) => ({
    description: String(rowData[1] ?? "").trim(),
    quantity: parseFloat(String(rowData[2] ?? "0")) || 0,
    unitPrice: parseFloat(String(rowData[3] ?? "0")) || 0,
    amount: parseFloat(String(rowData[4] ?? "0")) || 0,
  }));
  let discountData = invoiceDiscountSnapshot(parseInvoiceMetadata(invRow[19]).discountData);
  hydrateInvoiceDiscount(items, discountData);
  if (["draft", "created"].includes(String(invRow[8])) && references.salesOrderId) {
    const source = await getOrderDetail(references.salesOrderId);
    if (discountData?.sourceVersion !== source.order.version) discountData = resolveDiscount(items, undefined, source);
    hydrateInvoiceDiscount(items, discountData);
  }


  const customers = await getCustomers();
  const company = customers.find(
    (c) => c.companyId === customerId || c.id === customerId,
  );
  const companyName = company?.companyName || customerId;
  const { address, tin } = billedPartyDetails(company, customers, parseInvoiceMetadata(invRow[19]).serviceContext);

  const preparedBy = await resolvePreparedByTitle(createdBy, preparedByHeader);

  await populateServiceInvoiceTemplate(sheets, spreadsheetId, {
    companyName,
    address,
    tin,
    date,
    preparedBy,
    poNo: references.poNo,
    trNo: references.trNo,
    items,
    serviceContext: parseInvoiceMetadata(invRow[19]).serviceContext,
    discountSettings: discountData?.discountSettings,
    discountAmount: discountData?.discountAmount,
  });

  const gid = await getSheetTabGid(sheets, spreadsheetId, PRINT_TEMPLATE_SHEET);
  const printUrl = buildExportUrl(spreadsheetId, gid);
  const pdfBase64 = await fetchExportPdfBase64(printUrl);

  return { pdfBase64, printUrl };
}

async function exportServiceInvoiceFormPdf(): Promise<{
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

/** Overwrites saved invoice PDFs that inherit their references from one DR. */
async function regenerateStoredServiceInvoicePdfsForDr(_drNumber: number): Promise<void> {
  void _drNumber;
  // Physical paper scans are evidence and must never be regenerated.
}



type ManualCompletionRecord = {
  rowNumber: number;
  invoiceNo: string;
  salesOrderId: string;
  status: string;
  fulfillmentIds: string[];
  assignedTechnicianUserId: string;
};

async function readManualCompletionRecord(invoiceNo: string): Promise<ManualCompletionRecord> {
  let rowNumber = 0;
  let row: string[];
  if (isPostgresBackend()) {
    const found = await readInvoiceRow(invoiceNo);
    if (!found) throw new Error(`Invoice "${invoiceNo}" not found.`);
    row = found;
  } else {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();
    rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
    if (rowNumber <= 1) throw new Error(`Invoice "${invoiceNo}" not found.`);
    const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:U${rowNumber}` });
    row = response.data.values?.[0] || [];
  }
  const salesOrderId = String(row[18] ?? "").trim();
  if (!salesOrderId) throw new Error("A Service Invoice must be linked to a Sales Order before completing service.");
  const completion = parseManualCompletionData(row[19]);
  return { assignedTechnicianUserId: String(row[12] ?? ""), rowNumber, invoiceNo: String(row[0] ?? invoiceNo).trim(), salesOrderId, status: completion.status || "", fulfillmentIds: completion.fulfillmentIds || [] };
}

async function getServiceInvoiceManualCompletionRecord(invoiceNo: string): Promise<Pick<ManualCompletionRecord, "salesOrderId" | "status"> & { assignedTechnicianUserId: string }> {
  const record = await readManualCompletionRecord(invoiceNo);
  return { salesOrderId: record.salesOrderId, status: record.status, assignedTechnicianUserId: record.assignedTechnicianUserId };
}

async function writeManualCompletion(record: ManualCompletionRecord, values: { status: "COMPLETED" | "REVERSED"; completionDate: string; technicianId: string; technicianName: string; notes: string; fulfillmentIds: string[] }): Promise<void> {
  if (isPostgresBackend()) {
    const current = await readInvoiceRow(record.invoiceNo);
    await writeInvoiceCells(record.invoiceNo, { ManualCompletionData: JSON.stringify({ ...parseManualCompletionData(current?.[19]), ...values }) });
    return;
  }
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const current = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICES_SHEET}!T${record.rowNumber}` });
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${SERVICE_INVOICES_SHEET}!T${record.rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[JSON.stringify({ ...parseManualCompletionData(current.data.values?.[0]?.[0]), ...values })]] },
  });
}

/** Completes every active, unfulfilled service line for a Service Invoice. */
async function completeServiceInvoiceManually(invoiceNo: string, input: ManualServiceCompletionInput, actor: Actor, allowReplace: boolean): Promise<void> {
  // One transaction on PostgreSQL: a failed fulfillment post leaves the invoice metadata (and any reversal) unchanged.
  return inInvoiceTx(actor.userId, () => completeServiceInvoiceManuallyImpl(invoiceNo, input, actor, allowReplace), { salesOrders: true });
}

async function completeServiceInvoiceManuallyImpl(invoiceNo: string, input: ManualServiceCompletionInput, actor: Actor, allowReplace: boolean): Promise<void> {
  const record = await readManualCompletionRecord(invoiceNo);
  const technician = await getUserById(input.technicianUserId);
  if (!technician?.fullName.trim()) throw new Error("Technician / responsible person must be an active application user.");
  if (!input.completionDate.trim()) throw new Error("Completion date is required.");
  if (!input.notes.trim()) throw new Error("Completion notes are required.");
  let detail = await getOrderDetail(record.salesOrderId);
  if (record.status === "COMPLETED") {
    if (!allowReplace) throw new Error("This Service Invoice is already manually completed.");
    const prior = detail.fulfillments.filter((entry) => entry.status === "POSTED" && entry.sourceDocumentType === "SERVICE_INVOICE" && entry.sourceDocumentId === record.invoiceNo);
    if (prior.length) {
      detail = await postFulfillments(actor, record.salesOrderId, {
        commandId: crypto.randomUUID(), expectedVersion: detail.order.version,
        entries: prior.map((entry) => ({ salesOrderItemId: entry.salesOrderItemId, type: "REVERSAL", quantity: entry.quantity, effectiveDate: input.completionDate, sourceDocumentType: "SERVICE_INVOICE", sourceDocumentId: record.invoiceNo, sourceLineId: entry.sourceLineId, evidenceDriveFileId: "", reversesFulfillmentId: entry.fulfillmentId })),
      });
    }
  }
  const serviceLines = detail.items.filter((item) => item.lineStatus === "ACTIVE" && item.lineType === "SERVICE");
  if (!serviceLines.length) throw new Error("The linked Sales Order has no active service lines to complete.");
  if (serviceLines.some((item) => item.fulfilledQty > 0)) throw new Error("One or more service lines are already fulfilled. Reverse the existing completion before using manual completion.");
  const commandId = crypto.randomUUID();
  const completed = await postFulfillments(actor, record.salesOrderId, {
    commandId, expectedVersion: detail.order.version,
    entries: serviceLines.map((item) => ({ salesOrderItemId: item.salesOrderItemId, type: "SERVICE_COMPLETION", quantity: Math.max(0, (item.quantity ?? 0) - item.cancelledQty), effectiveDate: input.completionDate, sourceDocumentType: "SERVICE_INVOICE", sourceDocumentId: record.invoiceNo, sourceLineId: item.salesOrderItemId, evidenceDriveFileId: "", reversesFulfillmentId: "" })),
  });
  const fulfillmentIds = completed.fulfillments.filter((entry) => entry.commandId === commandId).map((entry) => entry.fulfillmentId);
  await writeManualCompletion(record, { status: "COMPLETED", completionDate: input.completionDate, technicianId: technician.userId, technicianName: technician.fullName, notes: input.notes.trim(), fulfillmentIds });
}

/** Admin-only correction that reverses the manual completion posted from an invoice. */
async function reverseManualServiceInvoiceCompletion(invoiceNo: string, reversalDate: string, notes: string, actor: Actor): Promise<void> {
  return inInvoiceTx(actor.userId, () => reverseManualServiceInvoiceCompletionImpl(invoiceNo, reversalDate, notes, actor), { salesOrders: true });
}

async function reverseManualServiceInvoiceCompletionImpl(invoiceNo: string, reversalDate: string, notes: string, actor: Actor): Promise<void> {
  const record = await readManualCompletionRecord(invoiceNo);
  if (record.status !== "COMPLETED") throw new Error("This Service Invoice has no active manual completion to reverse.");
  const detail = await getOrderDetail(record.salesOrderId);
  const prior = detail.fulfillments.filter((entry) => entry.status === "POSTED" && entry.sourceDocumentType === "SERVICE_INVOICE" && entry.sourceDocumentId === record.invoiceNo);
  if (!prior.length) throw new Error("The manual completion fulfillment entries were not found.");
  await postFulfillments(actor, record.salesOrderId, {
    commandId: crypto.randomUUID(), expectedVersion: detail.order.version,
    entries: prior.map((entry) => ({ salesOrderItemId: entry.salesOrderItemId, type: "REVERSAL", quantity: entry.quantity, effectiveDate: reversalDate, sourceDocumentType: "SERVICE_INVOICE", sourceDocumentId: record.invoiceNo, sourceLineId: entry.sourceLineId, evidenceDriveFileId: "", reversesFulfillmentId: entry.fulfillmentId })),
  });
  await writeManualCompletion(record, { status: "REVERSED", completionDate: reversalDate, technicianId: "", technicianName: actor.displayName, notes: notes.trim(), fulfillmentIds: record.fulfillmentIds });
}

/** Syncs direct service-only Sales Order invoices and overwrites their saved PDFs. */
async function syncSalesOrderServiceInvoiceReferences(salesOrderId: string): Promise<void> {
  if (isPostgresBackend()) {
    // Direct invoices (no DR, not a typed TR number) take the order's current Customer PO and Sales Order number.
    const order = await getOrderDetail(salesOrderId);
    await inInvoiceTx(currentActor() ?? "sales-order-reference-sync", async () => {
      await txQuery(
        `update ${INVOICE_TABLE} set po_number = nullif($2, ''), tr_number = nullif($3, '')
         where sales_order_id = $1 and reference_mode is distinct from 'TR_NUMBER' and dr_number is null
           and (po_number is distinct from nullif($2, '') or tr_number is distinct from nullif($3, ''))`,
        [salesOrderId, order.order.customerPONo || "", order.order.salesOrderNo || ""],
      );
    });
    return;
  }
  const order = await getOrderDetail(salesOrderId);
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${SERVICE_INVOICES_SHEET}!A2:U` });
  const matches = (response.data.values ?? []).map((row, index) => ({ row, rowNumber: index + 2 }))
    .filter(({ row }) => row[20] !== "TR_NUMBER" && !String(row[11] ?? "").trim() && String(row[18] ?? "").trim() === salesOrderId);
  if (!matches.length) return;
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: { valueInputOption: "USER_ENTERED", data: matches.flatMap(({ rowNumber }) => [
      { range: `${SERVICE_INVOICES_SHEET}!Q${rowNumber}`, values: [[order.order.customerPONo || ""]] },
      { range: `${SERVICE_INVOICES_SHEET}!R${rowNumber}`, values: [[order.order.salesOrderNo || ""]] },
    ]) },
  });

}

async function testPopulateServiceInvoiceTemplateWithDuplicatedItems(
  invoiceNo: string,
): Promise<void> {
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();

  const rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
  if (rowNumber <= 1) throw new Error(`Invoice "${invoiceNo}" not found.`);

  const invResponse = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SERVICE_INVOICES_SHEET}!A${rowNumber}:L${rowNumber}`,
  });
  const invRow = invResponse.data.values?.[0] || [];
  const date = String(invRow[1] ?? "").trim();
  const customerId = String(invRow[2] ?? "").trim();
  const preparedByHeader = String(invRow[3] ?? "").trim();
  const createdBy = String(invRow[4] ?? "").trim();

  const itemRowsData = await findInvoiceItemRows(
    sheets,
    spreadsheetId,
    invoiceNo,
  );
  const originalItems: ServiceInvoiceItem[] = itemRowsData.map(
    ({ rowData }) => ({
      description: String(rowData[1] ?? "").trim(),
      quantity: parseFloat(String(rowData[2] ?? "0")) || 0,
      unitPrice: parseFloat(String(rowData[3] ?? "0")) || 0,
      amount: parseFloat(String(rowData[4] ?? "0")) || 0,
    }),
  );

  if (originalItems.length === 0) {
    throw new Error(
      `No items found for invoice "${invoiceNo}". Cannot duplicate.`,
    );
  }

  const maxItems = TEMPLATE_ITEM_END_ROW - TEMPLATE_ITEM_START_ROW + 1;
  const duplicatedItems: ServiceInvoiceItem[] = [];
  let cycleCount = 1;

  while (duplicatedItems.length < maxItems) {
    for (const item of originalItems) {
      if (duplicatedItems.length >= maxItems) break;
      duplicatedItems.push({
        description: `${item.description} (${cycleCount})`,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        amount: item.amount,
      });
    }
    cycleCount++;
  }

  const customers = await getCustomers();
  const company = customers.find(
    (c) => c.companyId === customerId || c.id === customerId,
  );
  const companyName = company?.companyName || customerId;
  const address = company?.address || "";
  const tin = company?.tin || "";

  const preparedBy = await resolvePreparedByTitle(createdBy, preparedByHeader);

  await populateServiceInvoiceTemplate(sheets, spreadsheetId, {
    companyName,
    address,
    tin,
    date,
    preparedBy,
    items: duplicatedItems,
  });
}


/**
 * Best-effort ServiceInvoices O:P link used by the Service Report module after
 * create/acknowledge/void transitions. Writes ONLY columns O and P - existing
 * columns (including the M/N assigned technician) are never shifted.
 */
async function syncServiceInvoiceReportLink(
  invoiceNo: string,
  reportId: string,
  reportStatus: string,
): Promise<void> {
  if (isPostgresBackend()) {
    try {
      await inInvoiceTx("service-report-link", async () => {
        if (!(await readInvoiceRow(invoiceNo))) return;
        await writeInvoiceCells(invoiceNo, { ServiceReportId: reportId, ServiceReportStatus: reportStatus });
      });
    } catch (error) {
      console.error("syncServiceInvoiceReportLink failed (non-fatal):", error);
    }
    return;
  }
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();
    const rowNumber = await findInvoiceRow(sheets, spreadsheetId, invoiceNo);
    if (rowNumber <= 1) return;
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${SERVICE_INVOICES_SHEET}!O${rowNumber}:P${rowNumber}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[reportId, reportStatus]] },
    });
  } catch (error) {
    console.error("syncServiceInvoiceReportLink failed (non-fatal):", error);
  }
}

/** Update only editable invoice snapshots when a Sales Order changes. */
async function syncSalesOrderInvoiceDiscounts(source: { order: import("@/types/salesOrder").SalesOrder; items: import("@/types/salesOrder").SalesOrderItem[] }): Promise<Record<string, InvoiceDiscountData>> {
  // On PostgreSQL the allocation joins the caller's transaction (or opens its own) under the invoices lock.
  return inInvoiceTx(currentActor() ?? "invoice-discount-sync", () => syncSalesOrderInvoiceDiscountsImpl(source));
}

async function syncSalesOrderInvoiceDiscountsImpl(source: { order: import("@/types/salesOrder").SalesOrder; items: import("@/types/salesOrder").SalesOrderItem[] }): Promise<Record<string, InvoiceDiscountData>> {
  const pg = isPostgresBackend();
  const sheets = pg ? undefined : await getSheetsClient();
  const spreadsheetId = pg ? "" : await getDatabaseSpreadsheetId();
  const rows: string[][] = pg ? await sheetRowsForRange(SERVICE_INVOICES_RANGE) : ((await sheets!.spreadsheets.values.get({ spreadsheetId, range: SERVICE_INVOICES_RANGE })).data.values || []) as string[][];
  const linked = rows.map((row, index) => ({ row, index })).filter(({ row }) => String(row[18]) === source.order.salesOrderId && ["draft", "created", "paid"].includes(String(row[8])));
  if (!linked.some(({ row }) => ["draft", "created"].includes(String(row[8])))) return {};
  const allItems = pg ? await sheetRowsForRange(SERVICE_INVOICE_ITEMS_RANGE) : await readServiceInvoiceItemValues(sheets!, spreadsheetId);
  const invoices = linked.map(({ row, index }) => {
    const metadata = parseInvoiceMetadata(row[19]);
    const items = allItems.filter(item => String(item[0]) === String(row[0])).map(item => ({ description: String(item[1]), quantity: Number(item[2]) || 0, unitPrice: Number(item[3]) || 0, productId: String(item[5] || "") || undefined }));
    hydrateInvoiceDiscount(items, invoiceDiscountSnapshot(metadata.discountData));
    return { row, index, metadata, items, status: String(row[8]), discountData: invoiceDiscountSnapshot(metadata.discountData) };
  });
  const allocations = allocateInvoiceDiscounts(source, invoices, invoiceKind);
  const result: Record<string, InvoiceDiscountData> = {};
  const draftOrCreated = invoices.flatMap(({ row, metadata }, i) => (["draft", "created"].includes(String(row[8])) ? [{ invoiceNo: String(row[0]), metadata, discountData: allocations[i] }] : []));
  if (pg) {
    for (const { invoiceNo, metadata, discountData } of draftOrCreated) {
      result[invoiceNo] = discountData;
      await writeInvoiceCells(invoiceNo, { ManualCompletionData: JSON.stringify({ ...metadata, discountData }) });
    }
    return result;
  }
  const data = invoices.flatMap(({ row, index, metadata }, i) => {
    if (!["draft", "created"].includes(String(row[8]))) return [];
    const discountData = allocations[i]; result[String(row[0])] = discountData;
    return [{ range: `${SERVICE_INVOICES_SHEET}!T${index + 2}`, values: [[JSON.stringify({ ...metadata, discountData })]] }];
  });
  await sheets!.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data } });
  return result;
}

return { readInvoiceItemRows, resolvePreparedByPosition, updateServiceInvoicePayment, recordServiceInvoiceScan, getServiceInvoices, processServiceInvoice, updateServiceInvoiceCategory, cancelAndCreateCorrectedServiceInvoice, updateServiceInvoice, ensureServiceInvoiceDocumentTrackerAssignment, deleteServiceInvoice, populateAndExportServiceInvoiceFormPdf, exportServiceInvoiceFormPdf, regenerateStoredServiceInvoicePdfsForDr, getServiceInvoiceManualCompletionRecord, completeServiceInvoiceManually, reverseManualServiceInvoiceCompletion, syncSalesOrderServiceInvoiceReferences, testPopulateServiceInvoiceTemplateWithDuplicatedItems, syncServiceInvoiceReportLink, syncSalesOrderInvoiceDiscounts };
}

/** Every billed invoice (SR and SI) linked to a Sales Order, with its VAT-inclusive total. */
export interface SalesOrderLinkedInvoice { invoiceKind: InvoiceKind; invoiceNo: string; date: string; status: string; paymentStatus: InvoicePaymentStatus; drNumber: string; total: number }
export async function readSalesOrderLinkedInvoices(salesOrderId: string): Promise<SalesOrderLinkedInvoice[]> {
  const pg = isPostgresBackend();
  const sheets = pg ? undefined : await getSheetsClient();
  const spreadsheetId = pg ? "" : await getDatabaseSpreadsheetId();
  const read = async (range: string): Promise<string[][]> => pg ? sheetRowsForRange(range) : ((await sheets!.spreadsheets.values.get({ spreadsheetId, range })).data.values || []) as string[][];
  const kinds: Array<{ kind: InvoiceKind; headers: string; items: string }> = [
    { kind: "service", headers: "ServiceInvoices!A2:U", items: "ServiceInvoiceItems!A2:E" },
    { kind: "sales", headers: "SalesInvoices!A2:U", items: "SalesInvoiceItems!A2:E" },
  ];
  const result = await Promise.all(kinds.map(async ({ kind, headers, items }) => {
    const rows = (await read(headers))
      .filter((row) => String(row[18] ?? "").trim() === salesOrderId && BILLED_INVOICE_STATUSES.includes(String(row[8] ?? "").trim()));
    if (!rows.length) return [];
    const itemRows = await read(items);
    return rows.map((row) => {
      const invoiceNo = String(row[0] ?? "").trim();
      const lines = itemRows.filter((item) => String(item[0] ?? "").trim() === invoiceNo).map((item) => ({ description: String(item[1] ?? ""), quantity: Number(item[2]) || 0, unitPrice: Number(item[3]) || 0 }));
      const metadata = parseInvoiceMetadata(row[19]);
      const status = String(row[8] ?? "").trim();
      const discountAmount = invoiceDiscountSnapshot(metadata.discountData)?.discountAmount;
      return { invoiceKind: kind, invoiceNo, date: String(row[1] ?? "").trim(), status, paymentStatus: paymentStatusFor(status, metadata), drNumber: String(row[11] ?? "").trim(), total: invoiceTotals({ items: lines, discountAmount, invoiceKind: kind }).grandTotal };
    });
  }));
  return result.flat();
}

/** Live Service and Sales Invoice numbers linked to a DR (column L), ignoring cancelled, void and deleted ones. */
export async function readDrLinkedInvoiceNumbers(drNumber: number): Promise<string[]> {
  const ranges = ["ServiceInvoices!A2:L", "SalesInvoices!A2:L"];
  const tables = isPostgresBackend()
    ? await Promise.all(ranges.map((range) => sheetRowsForRange(range)))
    : await (async () => {
        const sheets = await getSheetsClient();
        const spreadsheetId = await getDatabaseSpreadsheetId();
        return (await Promise.all(ranges.map((range) => sheets.spreadsheets.values.get({ spreadsheetId, range })))).map((response) => response.data.values || []);
      })();
  return tables.flatMap((values) => values
    .filter((row) => Number(row[11]) === drNumber && !["cancelled", "void", "deleted"].includes(String(row[8] ?? "").trim()))
    .map((row) => String(row[0] ?? "").trim())
    .filter(Boolean));
}
