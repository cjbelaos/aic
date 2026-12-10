import { assertQuotationTerms, QuotationError } from "@/lib/quotationTerms";
import { isPostgresBackend } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import { preserveLegacyQuotation, getQuotationHistory } from "@/lib/quotationHistory";
import { withQuotationLock } from "@/lib/quotationLock";
import { createQuotationPg, deleteQuotationPg, setQuotationStatusPg, updateQuotationPg } from "@/lib/quotationPostgres";
import { parseDiscountJson, validateDiscount, type DiscountSettings } from "./discounts";
import { quotationTotals } from "./quotationPricing";
import { randomUUID } from "crypto";
import { isDraftQuotationReference } from "./quotationReference";
import {
  getSheetsClient,
  getDatabaseSpreadsheetId,
  getSheetsAndDriveClient,
} from "@/lib/googleSheets";
import {
  Quotation,
  CreateQuotationPayload,
  QuotationStatus,
  QuotationDetail,
  QuotationNotation,
  QuotationPricingMode,
} from "@/types/quotation";
import {
  parseQuotationPricingCells,
  parseQuotationRowValues,
  quotationAuditCells,
  quotationCellRange,
  quotationCellSpanRange,
  quotationPricingCells,
  quotationRowValues,
  quotationSheetRange,
  QUOTATION_ROW_COLUMN_COUNT,
  QUOTATION_ROW_HEADERS,
  columnLetter,
} from "@/lib/quotationRow";
import { Readable } from "stream";
import { replaceChildRowsInPlace } from "@/lib/sheetChildRows";

const QUOTATIONS_SHEET = "Quotations";
const QUOTATION_DETAILS_SHEET = "QuotationDetails";
const QUOTATION_NOTATIONS_SHEET = "QuotationNotations";

// The Quotations tab has 27 columns (A..AA) and the layout is owned by
// src/lib/quotationRow.ts:
//   ... G ShippingFee, H PricingMode, I SingleTotalPrice, J PaymentTermId ...
//   Q Status, R CreatedBy, S CreatedAt, T UpdatedBy, U UpdatedAt
// Historical rows have blank H/I: they read back as PER_LINE with no single
// total, so their stored amounts are never re-derived or rewritten.
const RANGE_QUOTATIONS = quotationSheetRange(QUOTATIONS_SHEET);
const RANGE_DETAILS = `${QUOTATION_DETAILS_SHEET}!A2:M`;
const RANGE_NOTATIONS = `${QUOTATION_NOTATIONS_SHEET}!A2:F`;

const DETAILS_COL_COUNT = 13;
const NOTATIONS_COL_COUNT = 6;

// ──────────────── Shared helpers ────────────────

/** Adds only the additive header cells; historical quotation values are never backfilled. */
export async function ensureQuotationColumns(): Promise<void> {
  if (isPostgresBackend()) return; // the columns are part of the schema
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const metadata = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties" });
  const sheet = metadata.data.sheets?.find(sheet => sheet.properties?.title === QUOTATIONS_SHEET)?.properties;
  if (sheet?.sheetId == null) throw new Error("Quotations sheet not found.");
  const columnCount = sheet.gridProperties?.columnCount || 0;
  // Validate the existing additive headers (within the current grid) before
  // any write, so an unexpected header leaves the sheet untouched.
  const headerEnd = Math.min(columnCount, QUOTATION_ROW_COLUMN_COUNT);
  const header = headerEnd > 21
    ? (await sheets.spreadsheets.values.get({ spreadsheetId, range: `Quotations!V1:${columnLetter(headerEnd - 1)}1` })).data.values?.[0] || []
    : [];
  const requests = QUOTATION_ROW_HEADERS.slice(21).flatMap((label, index) => {
    const current = String(header[index] ?? "").trim();
    if (current && current !== label) throw new Error(`Quotations column ${index + 22} contains an unexpected header: ${current}.`);
    return current ? [] : [{ updateCells: { range: { sheetId: sheet.sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: index + 21, endColumnIndex: index + 22 }, rows: [{ values: [{ userEnteredValue: { stringValue: label } }] }], fields: "userEnteredValue" } }];
  });
  if (columnCount < QUOTATION_ROW_COLUMN_COUNT) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [
      { appendDimension: { sheetId: sheet.sheetId, dimension: "COLUMNS", length: QUOTATION_ROW_COLUMN_COUNT - columnCount } },
    ] } });
  }
  if (requests.length) await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
}

function assertSavableQuotation(payload: { terms?: unknown; delivery?: unknown; warranty?: unknown; status?: string }): void {
  assertQuotationTerms(payload);
  if (payload.status && !["DRAFT", "SAVED", "SENT"].includes(payload.status)) throw new QuotationError("Invalid quotation status.");
  if (payload.status === "SENT") throw new QuotationError("Use Send to Client to send a quotation and record its sent history.");
}

/** Quotations read range clamped to the grid, so a sheet not yet widened still reads. */
async function quotationReadRange(spreadsheetId: string): Promise<string> {
  const sheets = await getSheetsClient();
  const metadata = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties" });
  const width = metadata.data.sheets?.find(s => s.properties?.title === QUOTATIONS_SHEET)?.properties?.gridProperties?.columnCount ?? 27;
  return `${QUOTATIONS_SHEET}!A2:${columnLetter(Math.min(width, QUOTATION_ROW_COLUMN_COUNT) - 1)}`;
}

/** PostgreSQL needs no spreadsheet. */
const databaseId = async () => (isPostgresBackend() ? "" : getDatabaseSpreadsheetId());

async function fetchAllSheetData(spreadsheetId: string) {
  if (isPostgresBackend()) {
    const [quotRows, detailRows, notationRows] = await Promise.all([
      sheetRowsForRange(`${QUOTATIONS_SHEET}!A2:${columnLetter(QUOTATION_ROW_COLUMN_COUNT - 1)}`),
      sheetRowsForRange(RANGE_DETAILS),
      sheetRowsForRange(RANGE_NOTATIONS),
    ]);
    return { quotRows, detailRows, notationRows };
  }
  const sheets = await getSheetsClient();
  const metadata = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties" });
  const width = metadata.data.sheets?.find(s => s.properties?.title === QUOTATIONS_SHEET)?.properties?.gridProperties?.columnCount ?? 27;
  const readRange = `${QUOTATIONS_SHEET}!A2:${columnLetter(Math.min(width, QUOTATION_ROW_COLUMN_COUNT) - 1)}`;
  const response = await sheets.spreadsheets.values.batchGet({
    spreadsheetId,
    ranges: [readRange, RANGE_DETAILS, RANGE_NOTATIONS],
  });
  const valueRanges = response.data.valueRanges || [];
  return {
    quotRows: valueRanges[0]?.values || [],
    detailRows: valueRanges[1]?.values || [],
    notationRows: valueRanges[2]?.values || [],
  };
}

function findQuotationIndex(rows: string[][], quotationNo: string): number {
  return rows.findIndex(
    (r) => String(r[0] || "").trim() === String(quotationNo).trim(),
  );
}

function quotationReference(rows: string[][], requested: string, status: QuotationStatus) {
  if (!isDraftQuotationReference(requested)) return requested;
  if (status === "DRAFT") return requested || `DRAFT-${randomUUID()}`;
  const prefix = `Q-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
  const highest = rows.reduce((maximum, row) => {
    const reference = String(row[0] ?? "");
    const sequence = reference.startsWith(prefix + "-") ? Number(reference.slice(prefix.length + 1)) : 0;
    return Math.max(maximum, Number.isFinite(sequence) ? sequence : 0);
  }, 0);
  return `${prefix}-${String(highest + 1).padStart(3, "0")}`;
}

function parseAudit(row: readonly unknown[], offset: number) {
  return { createdBy: String(row[offset] ?? ""), createdAt: String(row[offset + 1] ?? ""), updatedBy: String(row[offset + 2] ?? ""), updatedAt: String(row[offset + 3] ?? "") };
}

function auditValues(actor: string, timestamp: string, existing?: readonly unknown[], offset = 0) {
  return [existing ? String(existing[offset] ?? "") : actor, existing ? String(existing[offset + 1] ?? "") : timestamp, actor, timestamp];
}

/**
 * Resolves the H/I pair for a write. A caller that omits `pricingMode` (older
 * client or an import path) keeps the stored mode instead of clearing it: a blank
 * stored cell is written back as PER_LINE/0, which is the same meaning and infers
 * no price, so an unrelated save never changes a historical amount.
 */
function pricingCellsForWrite(payload: CreateQuotationPayload, existing?: readonly unknown[]): [QuotationPricingMode, number] {
  if (payload.pricingMode === undefined) {
    return existing ? parseQuotationPricingCells(existing) : ["PER_LINE", 0];
  }
  return quotationPricingCells(payload.pricingMode, payload.singleTotalPrice);
}

function parseDetailRow(row: readonly unknown[]): QuotationDetail {
  return {
    quotationNo: String(row[0] ?? "").trim(),
    productId: String(row[1] ?? "") || undefined,
    productCodeSnapshot: String(row[2] ?? "") || undefined,
    description: String(row[3] ?? ""),
    quantity: Number(row[4]) || 0,
    unit: String(row[5] ?? ""),
    unitPrice: Number(row[6]) || 0,
    customerId: String(row[7] ?? "") || undefined,
    ...parseAudit(row, 8),
    notes: String((parseLineMetadata(row[12])).notes ?? ""),
    discountSettings: parseDiscountJson(parseLineMetadata(row[12]).discountSettings),
  };
}

function detailRow(quotationNo: string, item: QuotationDetail, customerId?: string) {
  return [quotationNo, item.productId || "", item.productCodeSnapshot || "", item.description || "", item.quantity ?? 0, item.unit || "", item.unitPrice ?? 0, customerId || item.customerId || ""];
}

function aggregateDetailRows(detailRows: readonly (readonly unknown[])[], quotationNo: string): QuotationDetail[] {
  return detailRows.filter(row => String(row[0] ?? "").trim() === quotationNo.trim()).map(parseDetailRow);
}

function aggregateNotationRows(
  notationRows: readonly (readonly unknown[])[],
  quotationNo: string,
): QuotationNotation[] {
  const notation: QuotationNotation[] = [];
  notationRows.forEach((nRow) => {
    if (String(nRow[0] || "").trim() === String(quotationNo).trim()) {
      const text = String(nRow[1] || "").trim();
      if (text) {
        notation.push({
          quotationNo: String(nRow[0] || "").trim(),
          notation: text,
          ...parseAudit(nRow, 2),
        });
      }
    }
  });
  return notation;
}

function parseQuotationRow(
  row: string[],
  index: number,
  detailsMap: Map<string, QuotationDetail[]>,
  notationsMap: Map<string, QuotationNotation[]>,
): Quotation {
  const values = parseQuotationRowValues(row);
  const quotationNo = values.quotationNo;
  return {
    id: `quot_${index + 2}`,
    quotationNo,
    customerId: values.customerId || detailsMap.get(quotationNo)?.[0]?.customerId,
    customer: values.customer,
    description: values.description,
    amount: values.amount,
    discount: values.discount,
    discountSettings: values.discountSettings,
    shippingFee: values.shippingFee,
    paymentTermId: values.paymentTermId || undefined,
    terms: values.paymentTerms,
    file: values.file,
    date: values.date,
    preparedBy: values.preparedBy,
    approvedBy: values.approvedBy,
    sentBy: values.sentBy,
    status: (values.status as QuotationStatus) || "DRAFT",
    pricingMode: values.pricingMode,
    singleTotalPrice: values.singleTotalPrice,
    createdBy: values.createdBy,
    createdAt: values.createdAt,
    updatedBy: values.updatedBy,
    updatedAt: values.updatedAt,
    items: detailsMap.get(quotationNo) || [],
    notation: notationsMap.get(quotationNo) || [],
    delivery: values.delivery,
    warranty: values.warranty,
    revision: values.revision,
    revisionPending: values.revisionPending,
    lastSentAt: values.lastSentAt,
    recommendedByUserId: values.recommendedByUserId,
    recommendedByName: values.recommendedByName,
  };
}

function buildDetailAndNotationMaps(
  detailRows: string[][],
  notationRows: string[][],
) {
  const detailsMap = new Map<string, QuotationDetail[]>();
  detailRows.forEach((row) => {
    const quotationNo = String(row[0] || "").trim();
    if (!quotationNo) return;
    if (!detailsMap.has(quotationNo)) detailsMap.set(quotationNo, []);
    detailsMap.get(quotationNo)!.push(parseDetailRow(row));
  });

  const notationsMap = new Map<string, QuotationNotation[]>();
  notationRows.forEach((row) => {
    const quotationNo = String(row[0] || "").trim();
    const text = String(row[1] || "").trim();
    if (!quotationNo || !text) return;
    if (!notationsMap.has(quotationNo)) notationsMap.set(quotationNo, []);
    notationsMap.get(quotationNo)!.push({ quotationNo, notation: text, ...parseAudit(row, 2) });
  });

  return { detailsMap, notationsMap };
}

function buildQuotationRow(
  row: string[],
  quotationNo: string,
  targetIndex: number,
  items: QuotationDetail[],
  notation: QuotationNotation[],
): Quotation {
  const values = parseQuotationRowValues(row);
  return {
    id: `quot_${targetIndex + 2}`,
    quotationNo,
    customerId: values.customerId || items[0]?.customerId,
    customer: values.customer,
    description: values.description,
    amount: values.amount,
    discount: values.discount,
    discountSettings: values.discountSettings,
    shippingFee: values.shippingFee,
    paymentTermId: values.paymentTermId || undefined,
    terms: values.paymentTerms,
    file: values.file,
    date: values.date,
    preparedBy: values.preparedBy,
    approvedBy: values.approvedBy,
    sentBy: values.sentBy,
    status: (values.status as QuotationStatus) || "DRAFT",
    pricingMode: values.pricingMode,
    singleTotalPrice: values.singleTotalPrice,
    createdBy: values.createdBy,
    createdAt: values.createdAt,
    updatedBy: values.updatedBy,
    updatedAt: values.updatedAt,
    items,
    notation,
    delivery: values.delivery,
    warranty: values.warranty,
    revision: values.revision,
    revisionPending: values.revisionPending,
    lastSentAt: values.lastSentAt,
    recommendedByUserId: values.recommendedByUserId,
    recommendedByName: values.recommendedByName,
  };
}

// ──────────────── Public API ────────────────

export async function getQuotations(): Promise<Quotation[]> {
  try {
    const spreadsheetId = await databaseId();
    const { quotRows, detailRows, notationRows } =
      await fetchAllSheetData(spreadsheetId);
    if (quotRows.length === 0) return [];

    const { detailsMap, notationsMap } = buildDetailAndNotationMaps(
      detailRows,
      notationRows,
    );

    return quotRows.map((row, index) => parseQuotationRow(row, index, detailsMap, notationsMap));
  } catch (error) {
    console.error("Failed to fetch quotations:", error);
    throw error;
  }
}

export async function getQuotationsByDate(
  dateStr: string,
): Promise<Quotation[]> {
  try {
    const all = await getQuotations();
    return all.filter((q) => q.date === dateStr);
  } catch (error) {
    console.error(`Failed to fetch quotations for date ${dateStr}:`, error);
    throw error;
  }
}

export async function getQuotationByRefNo(
  quotationNo: string,
): Promise<Quotation | null> {
  try {
    const spreadsheetId = await databaseId();
    const { quotRows, detailRows, notationRows } =
      await fetchAllSheetData(spreadsheetId);

    const idx = findQuotationIndex(quotRows, quotationNo);
    if (idx === -1) return null;

    const row = quotRows[idx];
    const items = aggregateDetailRows(detailRows, quotationNo);
    const notation = aggregateNotationRows(notationRows, quotationNo);

    return buildQuotationRow(row, quotationNo, idx, items, notation);
  } catch (error) {
    console.error(`Failed to fetch quotation ${quotationNo}:`, error);
    throw error;
  }
}

export async function addQuotation(payload: CreateQuotationPayload, actor: string): Promise<Quotation> {
  assertSavableQuotation(payload);
  return withQuotationLock("__quotations-create__", () => addQuotationUnlocked(payload, actor));
}

async function addQuotationUnlocked(
  payload: CreateQuotationPayload,
  actor: string,
): Promise<Quotation> {
  try {
    assertSavableQuotation(payload);
    payload = normalizedQuotation(payload);
    await ensureQuotationColumns();
    const spreadsheetId = await databaseId();

    const { quotRows } = await fetchAllSheetData(spreadsheetId);
    const reference = quotationReference(quotRows, payload.quotationNo, payload.status);
    if (findQuotationIndex(quotRows, reference) >= 0) throw new QuotationError(`Quotation ${reference} already exists.`, 409);
    payload = { ...payload, quotationNo: reference, revision: 0, revisionPending: false, lastSentAt: "" };
    const nextIndex = quotRows.length + 2;
    const timestamp = new Date().toISOString();
    // Child rows (details/notations) are new here; the header row keeps the
    // shared R..U audit layout.
    const audit = auditValues(actor, timestamp);
    const auditCells = quotationAuditCells(actor, timestamp);

    const headerValues = quotationRowValues({
      quotationNo: payload.quotationNo || "",
      customerId: payload.customerId || "",
      customer: payload.customer || "",
      description: payload.description || "",
      amount: payload.amount ?? 0,
      discount: payload.discount ?? 0,
      discountSettings: payload.discountSettings,
      shippingFee: payload.shippingFee || 0,
      pricingMode: payload.pricingMode,
      singleTotalPrice: payload.singleTotalPrice,
      paymentTermId: payload.paymentTermId || "",
      paymentTerms: payload.terms || "",
      delivery: payload.delivery || "",
      warranty: payload.warranty || "",
      revision: payload.revision ?? 0,
      revisionPending: payload.revisionPending ?? false,
      lastSentAt: payload.lastSentAt || "",
      file: payload.file || "",
      date: payload.date || "",
      preparedBy: payload.preparedBy || "",
      approvedBy: payload.approvedBy || "",
      sentBy: payload.sentBy || "",
      status: payload.status || "DRAFT",
      recommendedByUserId: payload.recommendedByUserId || "",
      recommendedByName: payload.recommendedByName || "",
      ...auditCells,
    });

    const detailValues = (payload.items || []).map(item => [...detailRow(payload.quotationNo, item, payload.customerId), ...audit, lineMetadata(item)]);

    const notationValues = (payload.notation || []).map(
      (note: QuotationNotation) => [payload.quotationNo, note.notation || "", ...audit],
    );

    if (isPostgresBackend()) {
      await createQuotationPg(actor, { header: headerValues, details: detailValues, notations: notationValues });
      // The database stamps the audit times, so return what it stored.
      return (await getQuotationByRefNo(reference))!;
    }
    const sheets = await getSheetsClient();

    const writes = [
      sheets.spreadsheets.values.append({
        spreadsheetId,
        range: `${QUOTATIONS_SHEET}!A${nextIndex}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [headerValues] },
      }),
    ];

    if (detailValues.length > 0) {
      writes.push(
        sheets.spreadsheets.values.append({
          spreadsheetId,
          range: RANGE_DETAILS,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: detailValues },
        }),
      );
    }

    if (notationValues.length > 0) {
      writes.push(
        sheets.spreadsheets.values.append({
          spreadsheetId,
          range: RANGE_NOTATIONS,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: notationValues },
        }),
      );
    }

    await Promise.all(writes);

    return {
      id: `quot_${nextIndex}`,
      quotationNo: payload.quotationNo,
      customer: payload.customer,
      customerId: payload.customerId,
      description: payload.description,
      amount: payload.amount,
      discount: payload.discount,
      discountSettings: payload.discountSettings,
      shippingFee: payload.shippingFee || 0,
      paymentTermId: payload.paymentTermId,
      file: payload.file,
      date: payload.date,
      preparedBy: payload.preparedBy,
      approvedBy: payload.approvedBy,
      sentBy: payload.sentBy,
      status: payload.status || "DRAFT",
      items: aggregateDetailRows(detailValues, payload.quotationNo),
      pricingMode: parseQuotationRowValues(headerValues).pricingMode,
      singleTotalPrice: parseQuotationRowValues(headerValues).singleTotalPrice,
      ...auditCells,
      notation: aggregateNotationRows(notationValues, payload.quotationNo),
      terms: payload.terms || "",
      delivery: payload.delivery || "",
      warranty: payload.warranty || "",
      revision: payload.revision ?? 0,
      revisionPending: payload.revisionPending ?? false,
      lastSentAt: payload.lastSentAt || "",
      recommendedByUserId: payload.recommendedByUserId || "",
      recommendedByName: payload.recommendedByName || "",
    };
  } catch (error) {
    console.error("Failed to add quotation:", error);
    throw error;
  }
}

export async function updateQuotationStatus(quotationNo: string, newStatus: QuotationStatus, actor: string): Promise<void> {
  if (newStatus === "SENT") throw new QuotationError("Use Send to Client to send a quotation and record its sent history.");
  return withQuotationLock(quotationNo, () => updateQuotationStatusUnlocked(quotationNo, newStatus, actor));
}

async function updateQuotationStatusUnlocked(
  quotationNo: string,
  newStatus: QuotationStatus,
  actor: string,
): Promise<void> {
  try {
    if (newStatus === "SENT") throw new QuotationError("Use Send to Client to send a quotation and record its sent history.");
    const spreadsheetId = await databaseId();
    const sheets = isPostgresBackend() ? null : await getSheetsClient();
    const quotRows = sheets
      ? (await sheets.spreadsheets.values.get({ spreadsheetId, range: await quotationReadRange(spreadsheetId) })).data.values || []
      : (await fetchAllSheetData(spreadsheetId)).quotRows;
    if (newStatus !== "DRAFT" && isDraftQuotationReference(quotationNo)) throw new Error("Save the draft with a quotation number before changing its status.");
    const idx = findQuotationIndex(quotRows, quotationNo);
    if (idx === -1) {
      throw new Error(`Quotation ${quotationNo} not found.`);
    }

    const stored = parseQuotationRowValues(quotRows[idx]);
    assertQuotationTerms({ terms: stored.paymentTerms, delivery: stored.delivery, warranty: stored.warranty });
    if (stored.status === "SENT" || stored.lastSentAt || stored.revisionPending) throw new QuotationError("Use Revise quotation to change a previously sent quotation.", 409);

    if (!sheets) return setQuotationStatusPg(actor, quotationNo, newStatus);

    // Status lives in column Q; only T (UpdatedBy) and U (UpdatedAt) are written
    // with it, so the created pair (R/S) and every neighbouring column stay intact.
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: { valueInputOption: "RAW", data: [
        { range: quotationCellRange(idx + 2, "status", QUOTATIONS_SHEET), values: [[newStatus]] },
        { range: quotationCellSpanRange(idx + 2, "updatedBy", "updatedAt", QUOTATIONS_SHEET), values: [[actor, new Date().toISOString()]] },
      ] },
    });
  } catch (error) {
    console.error(`Failed to update status for ${quotationNo}:`, error);
    throw error;
  }
}

export async function deleteQuotationByRefNo(quotationNo: string, actor = "system:quotation-delete"): Promise<void> {
  return withQuotationLock(quotationNo, () => (isPostgresBackend()
    ? deleteQuotationPostgres(quotationNo.trim(), actor)
    : deleteQuotationByRefNoUnlocked(quotationNo)));
}

/** A sent or possibly delivered quotation is kept for its revision history. */
async function assertDeletable(quotationNo: string, stored: { status?: string; lastSentAt?: string; revisionPending?: boolean }): Promise<void> {
  if (stored.status === "SENT" || stored.lastSentAt || stored.revisionPending) throw new QuotationError("Previously sent quotations cannot be deleted; keep them for revision history.", 409);
  if ((await getQuotationHistory(quotationNo)).some(entry => entry.state !== "FAILED")) throw new QuotationError("This quotation has sent or unresolved delivery history and cannot be deleted.", 409);
}

async function deleteQuotationPostgres(quotationNo: string, actor: string): Promise<void> {
  const stored = await getQuotationByRefNo(quotationNo);
  if (!stored) return;
  await assertDeletable(quotationNo, stored);
  await deleteQuotationPg(actor, quotationNo);
}

async function deleteQuotationByRefNoUnlocked(
  quotationNo: string,
): Promise<void> {
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    const metaResp = await sheets.spreadsheets.get({ spreadsheetId });
    const width = metaResp.data.sheets?.find(s => s.properties?.title === QUOTATIONS_SHEET)?.properties?.gridProperties?.columnCount ?? 27;
    const valueResp = await sheets.spreadsheets.values.batchGet({ spreadsheetId,
      ranges: [`${QUOTATIONS_SHEET}!A2:${columnLetter(Math.min(width, QUOTATION_ROW_COLUMN_COUNT) - 1)}`, RANGE_DETAILS, RANGE_NOTATIONS],
    });

    const sheetMap = new Map<string, number>();
    metaResp.data.sheets?.forEach((sheet) => {
      if (sheet.properties?.title && sheet.properties.sheetId != null) {
        sheetMap.set(sheet.properties.title, sheet.properties.sheetId);
      }
    });

    const vr = valueResp.data.valueRanges || [];
    const quotRows = vr[0]?.values || [];
    const detailRows = vr[1]?.values || [];
    const notationRows = vr[2]?.values || [];

    const quotIdx = findQuotationIndex(quotRows, quotationNo);
    if (quotIdx === -1) return;
    await assertDeletable(quotationNo.trim(), parseQuotationRowValues(quotRows[quotIdx]));

    const collectRowNums = (rows: string[][]) => {
      const nums: number[] = [];
      rows.forEach((r, i) => {
        if (String(r[0] || "").trim() === quotationNo.trim()) nums.push(i + 2);
      });
      return nums;
    };

    const requests: any[] = [];
    const addDeleteReq = (sheetName: string, rowNums: number[]) => {
      const sheetId = sheetMap.get(sheetName);
      if (sheetId === undefined || rowNums.length === 0) return;
      rowNums
        .sort((a, b) => b - a)
        .forEach((rn) => {
          requests.push({
            deleteDimension: {
              range: {
                sheetId,
                dimension: "ROWS",
                startIndex: rn - 1,
                endIndex: rn,
              },
            },
          });
        });
    };

    addDeleteReq(QUOTATIONS_SHEET, [quotIdx + 2]);
    addDeleteReq(QUOTATION_DETAILS_SHEET, collectRowNums(detailRows));
    addDeleteReq(QUOTATION_NOTATIONS_SHEET, collectRowNums(notationRows));

    if (requests.length > 0) {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: { requests },
      });
    }
  } catch (error) {
    console.error(`Failed to delete quotation ${quotationNo}:`, error);
    throw error;
  }
}

export async function updateQuotation(quotationNo: string, payload: CreateQuotationPayload, actor: string): Promise<Quotation> {
  assertSavableQuotation(payload);
  return withQuotationLock(quotationNo, () => updateQuotationUnlocked(quotationNo, payload, actor));
}

async function updateQuotationUnlocked(
  quotationNo: string,
  payload: CreateQuotationPayload,
  actor: string,
): Promise<Quotation> {
  try {
    assertSavableQuotation(payload);
    payload = normalizedQuotation(payload);
    await ensureQuotationColumns();
    const spreadsheetId = await databaseId();

    const { quotRows, detailRows, notationRows } =
      await fetchAllSheetData(spreadsheetId);

    const quotIdx = findQuotationIndex(quotRows, quotationNo);
    if (quotIdx === -1) {
      throw new Error(`Quotation ${quotationNo} not found.`);
    }
    const stored = buildQuotationRow(quotRows[quotIdx], quotationNo, quotIdx,
      aggregateDetailRows(detailRows, quotationNo), aggregateNotationRows(notationRows, quotationNo));
    if (payload.updatedAt !== undefined && payload.updatedAt !== stored.updatedAt) throw new QuotationError("This quotation changed. Reload it before saving your edits.", 409);
    const wasSent = stored.status === "SENT" || Boolean(stored.lastSentAt) || Boolean(stored.revisionPending);
    if (stored.status === "SENT") await preserveLegacyQuotation(stored);
    const reference = quotationReference(quotRows, quotationNo, payload.status);
    payload = { ...payload, quotationNo: reference, file: stored.file, sentBy: stored.sentBy,
      revision: stored.revision, revisionPending: wasSent || stored.revisionPending,
      lastSentAt: stored.lastSentAt, status: wasSent ? "SAVED" : payload.status };
    const quotRowNum = quotIdx + 2;
    const timestamp = new Date().toISOString();
    const auditCells = quotationAuditCells(actor, timestamp, quotRows[quotIdx]);
    const pricing = pricingCellsForWrite(payload, quotRows[quotIdx]);

    const headerValues = quotationRowValues({
      quotationNo: payload.quotationNo || quotationNo,
      customerId: payload.customerId || "",
      customer: payload.customer || "",
      description: payload.description || "",
      amount: payload.amount ?? 0,
      discount: payload.discount ?? 0,
      discountSettings: payload.discountSettings,
      shippingFee: payload.shippingFee || 0,
      pricingMode: pricing[0],
      singleTotalPrice: pricing[1],
      paymentTermId: payload.paymentTermId || "",
      paymentTerms: payload.terms || "",
      delivery: payload.delivery || "",
      warranty: payload.warranty || "",
      revision: payload.revision ?? 0,
      revisionPending: payload.revisionPending ?? false,
      lastSentAt: payload.lastSentAt || "",
      file: payload.file || "",
      date: payload.date || "",
      preparedBy: payload.preparedBy || "",
      approvedBy: payload.approvedBy || "",
      sentBy: payload.sentBy || "",
      status: payload.status || "DRAFT",
      recommendedByUserId: payload.recommendedByUserId || "",
      recommendedByName: payload.recommendedByName || "",
      ...auditCells,
    });

    const matchingDetails = detailRows.filter(row => String(row[0] ?? "").trim() === quotationNo.trim());
    const newDetailValues = (payload.items || []).map((item, index) => [
      ...detailRow(payload.quotationNo || quotationNo, item, payload.customerId),
      ...auditValues(actor, timestamp, matchingDetails[index], 8),
      lineMetadata(item),
    ]);

    const matchingNotations = notationRows.filter(row => String(row[0] ?? "").trim() === quotationNo.trim());
    const newNotationValues = (payload.notation || []).map((note, index) => [
      reference, note.notation || "",
      ...auditValues(actor, timestamp, matchingNotations[index], 2),
    ]);
    if (isPostgresBackend()) {
      await updateQuotationPg(actor, String(quotRows[quotIdx][0]).trim(), { header: headerValues, details: newDetailValues, notations: newNotationValues });
      return (await getQuotationByRefNo(reference))!;
    }
    const sheets = await getSheetsClient();

    // 1. Update the main row (all columns, in sheet order).
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${QUOTATIONS_SHEET}!A${quotRowNum}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [headerValues] },
    });

    // 2. Update matched child rows in place, append extras, then delete only surplus rows.
    const details = detailRows.map((row, index) => ({ row, rowNumber: index + 2 })).filter(({ row }) => String(row[0] || "").trim() === quotationNo.trim());
    const notations = notationRows.map((row, index) => ({ row, rowNumber: index + 2 })).filter(({ row }) => String(row[0] || "").trim() === quotationNo.trim());
    await replaceChildRowsInPlace({ sheets, spreadsheetId, sheetName: QUOTATION_DETAILS_SHEET, columnCount: DETAILS_COL_COUNT, existingRows: details, values: newDetailValues });
    await replaceChildRowsInPlace({ sheets, spreadsheetId, sheetName: QUOTATION_NOTATIONS_SHEET, columnCount: NOTATIONS_COL_COUNT, existingRows: notations, values: newNotationValues });
    const items = aggregateDetailRows(newDetailValues, payload.quotationNo || quotationNo);
    const notation = aggregateNotationRows(
      newNotationValues,
      reference,
    );

    return {
      id: `quot_${quotRowNum}`,
      quotationNo: payload.quotationNo || quotationNo,
      customer: payload.customer,
      customerId: payload.customerId || items[0]?.customerId,
      description: payload.description,
      amount: payload.amount,
      discount: payload.discount,
      discountSettings: payload.discountSettings,
      shippingFee: payload.shippingFee || 0,
      paymentTermId: payload.paymentTermId,
      file: payload.file,
      date: payload.date,
      preparedBy: payload.preparedBy,
      approvedBy: payload.approvedBy,
      sentBy: payload.sentBy,
      status: payload.status || "DRAFT",
      items,
      pricingMode: pricing[0],
      singleTotalPrice: pricing[1],
      ...auditCells,
      notation,
      terms: payload.terms || "",
      delivery: payload.delivery || "",
      warranty: payload.warranty || "",
      revision: payload.revision ?? 0,
      revisionPending: payload.revisionPending ?? false,
      lastSentAt: payload.lastSentAt || "",
      recommendedByUserId: payload.recommendedByUserId || "",
      recommendedByName: payload.recommendedByName || "",
    };
  } catch (error) {
    console.error(`Failed to update quotation ${quotationNo}:`, error);
    throw error;
  }
}

export async function uploadPdfToDrive(params: {
  pdfBuffer: Buffer;
  clientName: string;
  quotationDescription: string;
  quotationNo: string;
}): Promise<{ fileId: string; webViewLink: string }> {
  const { drive } = await getSheetsAndDriveClient();
  const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID;

  if (!folderId) {
    throw new Error("Missing GOOGLE_DRIVE_FOLDER_ID environment variable.");
  }

  const backupTitle = `Quotation - ${params.clientName} - ${params.quotationDescription}.pdf`;

  const uploadedFile = await drive.files.create({
    requestBody: {
      name: backupTitle,
      parents: [folderId],
      mimeType: "application/pdf",
    },
    media: {
      mimeType: "application/pdf",
      body: Readable.from(params.pdfBuffer),
    },
    fields: "id, webViewLink",
  });

  try {
    await drive.permissions.create({
      fileId: uploadedFile.data.id!,
      requestBody: { role: "reader", type: "anyone" },
    });
  } catch (permError) {
    console.warn(
      "Could not set public read permission on Drive file:",
      permError,
    );
  }

  return {
    fileId: uploadedFile.data.id || "",
    webViewLink: uploadedFile.data.webViewLink || "",
  };
}

type SaveQuotationDataParams = {
  clientName: string;
  customerId?: string;
  paymentTermId?: string;
  quotationDescription: string;
  grandTotal: number;
  discount: number;
  discountSettings?: DiscountSettings;
  shippingFee?: number;
  quotationNo: string;
  preparedByName: string;
  approvedBy?: string;
  sentByName?: string;
  fileUrl?: string;
  status: "DRAFT" | "SAVED" | "SENT";
  items: Array<{
    productId?: string;
    productCodeSnapshot?: string;
    description: string;
    qty: number;
    unit: string;
    priceUnit: number;
    notes?: string;
    discountSettings?: DiscountSettings;
  }>;
  notations: string[];
  dateIssued?: string;
  validUntil?: string;
  terms?: string;
  delivery?: string;
  warranty?: string;
  /** Pricing mode of the quotation; defaults to the historical per-line mode. */
  pricingMode?: string;
  /** One combined price for the whole job (single-total mode only). */
  singleTotalPrice?: number;
  /** Already resolved against the Users sheet by the route. */
  recommendedByUserId?: string;
  recommendedByName?: string;
};
export async function saveQuotationData(params: SaveQuotationDataParams, actor: string): Promise<{ refNumber: string; date: string }> {
  assertSavableQuotation(params);
  return withQuotationLock("__quotations-create__", () => saveQuotationDataUnlocked(params, actor));
}
async function saveQuotationDataUnlocked(params: SaveQuotationDataParams, actor: string): Promise<{ refNumber: string; date: string }> {
  try {
    assertSavableQuotation(params);
    await ensureQuotationColumns();
    if (params.discountSettings) {
      params.discountSettings = validateDiscount(params.discountSettings);
      if (params.discountSettings.mode === "OVERALL" && params.items.some(item => item.discountSettings?.value)) throw new Error("Overall and item discounts cannot be combined.");
      if (params.discountSettings.mode === "PER_ITEM" && params.pricingMode === "SINGLE_TOTAL") throw new Error("Use overall discounts for a single total price.");
      const total = quotationTotals(params.pricingMode, { lineItems: params.items.map(item => ({ quantity: item.qty, unitPrice: item.priceUnit, discountSettings: item.discountSettings })), singleTotalPrice: params.singleTotalPrice, discountSettings: params.discountSettings, shippingFee: params.shippingFee });
      params.grandTotal = total.grandTotal; params.discount = total.discount;
    }

    const spreadsheetId = await databaseId();

    const date = params.dateIssued || new Date().toISOString().split("T")[0];
    const { quotRows } = await fetchAllSheetData(spreadsheetId);
    const refNumber = quotationReference(quotRows, params.quotationNo, params.status);
    if (findQuotationIndex(quotRows, refNumber) >= 0) throw new QuotationError(`Quotation ${refNumber} already exists.`, 409);

    const timestamp = new Date().toISOString();
    // Child rows keep the 4-cell audit block; the header row uses R..U.
    const audit = auditValues(actor, timestamp);
    const auditCells = quotationAuditCells(actor, timestamp);
    const logRow = quotationRowValues({
      quotationNo: refNumber,
      customerId: params.customerId || "",
      customer: params.clientName,
      description: params.quotationDescription,
      amount: params.grandTotal || 0,
      discount: params.discount || 0,
      discountSettings: params.discountSettings,
      shippingFee: params.shippingFee || 0,
      pricingMode: params.pricingMode,
      singleTotalPrice: params.singleTotalPrice,
      paymentTermId: params.paymentTermId || "",
      paymentTerms: params.terms || "",
      delivery: params.delivery || "",
      warranty: params.warranty || "",
      revision: 0,
      revisionPending: false,
      lastSentAt: "",
      file: params.fileUrl || "",
      date,
      preparedBy: params.preparedByName,
      approvedBy: params.approvedBy || (params.status === "SENT" ? "Von Jeric Carmona" : ""),
      sentBy: params.sentByName || (params.status === "SENT" ? params.preparedByName : ""),
      status: params.status,
      recommendedByUserId: params.recommendedByUserId || "",
      recommendedByName: params.recommendedByName || "",
      ...auditCells,
    });

    const detailValues = (params.items || []).map(item => [...detailRow(refNumber, {
      quotationNo: refNumber, productId: item.productId, productCodeSnapshot: item.productCodeSnapshot,
      description: item.description, quantity: item.qty, unit: item.unit, unitPrice: item.priceUnit,
    }, params.customerId), ...audit, lineMetadata(item)]);

    const notationValues = (params.notations || []).map((note) => [
      refNumber,
      note || "",
      ...audit,
    ]);

    if (isPostgresBackend()) {
      await createQuotationPg(actor, { header: logRow, details: detailValues, notations: notationValues });
      return { refNumber, date };
    }
    const sheets = await getSheetsClient();

    const writes = [
      sheets.spreadsheets.values.append({
        spreadsheetId,
        range: RANGE_QUOTATIONS,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [logRow] },
      }),
    ];

    if (detailValues.length > 0) {
      writes.push(
        sheets.spreadsheets.values.append({
          spreadsheetId,
          range: RANGE_DETAILS,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: detailValues },
        }),
      );
    }

    if (notationValues.length > 0) {
      writes.push(
        sheets.spreadsheets.values.append({
          spreadsheetId,
          range: RANGE_NOTATIONS,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: notationValues },
        }),
      );
    }

    await Promise.all(writes);

    return { refNumber, date };
  } catch (error) {
    console.error("Failed to save quotation data:", error);
    throw error;
  }
}

function parseLineMetadata(value: unknown): { notes?: string; discountSettings?: unknown } {
  try { const parsed = JSON.parse(String(value || "{}")); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; }
}
function lineMetadata(item: { notes?: string; discountSettings?: DiscountSettings }): string {
  return JSON.stringify({ notes: item.notes || "", discountSettings: item.discountSettings });
}
function normalizedQuotation(payload: CreateQuotationPayload): CreateQuotationPayload {
  if (!payload.discountSettings) return payload;
  const settings = validateDiscount(payload.discountSettings);
  if (settings.mode === "OVERALL" && payload.items.some(item => item.discountSettings?.value)) throw new Error("Overall and item discounts cannot be combined.");
  if (settings.mode === "PER_ITEM" && payload.pricingMode === "SINGLE_TOTAL") throw new Error("Use overall discounts for a single total price.");
  const totals = quotationTotals(payload.pricingMode, { lineItems: payload.items, singleTotalPrice: payload.singleTotalPrice, discountSettings: settings, shippingFee: payload.shippingFee });
  return { ...payload, discountSettings: settings, discount: totals.discount, amount: totals.grandTotal };
}
