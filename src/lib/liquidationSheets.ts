import crypto from "crypto";
import { CORRECTED_NON_VAT_REASON, getApprovalBlockError, getIncompleteReceiptError, getNonVatReasonError, getReferenceRequiredError, getVatReferenceError, getVatVendorError, hasDocumentReference, isAwaitingNonVatConfirmation, isNonVatConfirmed, withReceiptReferenceDates } from "@/lib/liquidation-validation";
import { getSheetsClient, getDatabaseSpreadsheetId } from "@/lib/googleSheets";
import { currentActor, dbQuery, inTransaction, isPostgresBackend, pgErrorCode, txQuery } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import { applyReferenceEdit } from "@/lib/liquidation-reference-edit";
import { getReopenSelfApprovedBlockReason } from "@/types/liquidation";
import type {
  Liquidation,
  LiquidationFull,
  ReceiptItem,
  ReceiptItemInput,
  ReferenceEdit,
} from "@/types/liquidation";

// ── Constants ──
const LIQUIDATIONS_SHEET = "Liquidations";
const RECEIPT_ITEMS_SHEET = "ReceiptItems";
const RANGE_LIQUIDATIONS = LIQUIDATIONS_SHEET; // Read the used range, including legacy sheets with fewer than 20 columns.
const RANGE_RECEIPT_ITEMS = `${RECEIPT_ITEMS_SHEET}!A2:AK`; // A=receiptItemId, B=liquidationId, C=date, D=description, E=miscellaneousCode, F=amount, G=receiptImageUrl, …:AB extended receipt columns, AC=createdBy, AD=createdAt, AE=updatedBy, AF=updatedAt, AG=ftiControlNo, AH=noReceiptNumber, AI=nonVatReason, AJ:AK=nonVatConfirmedBy/At

// ── Simple TTL Cache (matches ftiSheets.ts pattern) ──
const cache = new Map<string, { value: unknown; expires: number }>();
const CACHE_TTL_MS = 10_000;

function cacheGet<T>(key: string): T | undefined {
  if (isPostgresBackend()) return undefined;
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expires) {
    cache.delete(key);
    return undefined;
  }
  return entry.value as T;
}

function cacheSet(key: string, value: unknown): void {
  if (cache.size > 500) {
    for (const [k] of cache) cache.delete(k);
  }
  cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS });
}

export function invalidateLiquidationCache(): void {
  for (const [key] of cache) {
    if (
      key.startsWith("liq:liquidations") ||
      key.startsWith("liq:receiptItems")
    ) {
      cache.delete(key);
    }
  }
}

// ── Helpers ──
function generateUUID(): string {
  return crypto.randomUUID();
}

/**
 * Touches the audit columns (N=UpdatedBy, O=UpdatedAt) of a Liquidations row.
 */
async function touchLiquidationAuditColumns(
  rowNumber: number,
  updatedBy: string,
): Promise<void> {
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();
  const updatedAt = new Date().toISOString();
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!N${rowNumber}:O${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[updatedBy || "System", updatedAt]] },
  });
}

async function getSheetId(sheetName: string): Promise<number> {
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();
  const spreadsheet = await sheets.spreadsheets.get({ spreadsheetId });
  const sheet = spreadsheet.data.sheets?.find(
    (entry) => entry.properties?.title === sheetName,
  );
  const sheetId = sheet?.properties?.sheetId;
  if (sheetId === undefined || sheetId === null) {
    throw new Error(`Sheet "${sheetName}" not found or has invalid ID.`);
  }
  return sheetId;
}

async function deleteSheetRows(
  sheetName: string,
  rowNumbers: number[],
): Promise<void> {
  if (rowNumbers.length === 0) return;
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheetId = await getSheetId(sheetName);
  const sheets = await getSheetsClient();
  const sorted = [...new Set(rowNumbers)].sort((a, b) => b - a);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: sorted.map((rowNumber) => ({
        deleteDimension: {
          range: {
            sheetId,
            dimension: "ROWS",
            startIndex: rowNumber - 1,
            endIndex: rowNumber,
          },
        },
      })),
    },
  });
  invalidateLiquidationCache();
}

async function getAllLiquidationsRaw(): Promise<Liquidation[]> {
  const rows = isPostgresBackend()
    ? await sheetRowsForRange(`${LIQUIDATIONS_SHEET}!A2:T`)
    : ((await (await getSheetsClient()).spreadsheets.values.get({
        spreadsheetId: await getDatabaseSpreadsheetId(),
        range: RANGE_LIQUIDATIONS,
      })).data.values || []).slice(1);
  return rows
    .map((row) => ({
      liquidationId: (row[0] || "").toString().trim(),
      controlNo: (row[1] || "").toString().trim(),
      userId: (row[2] || "").toString().trim(),
      totalAmount: parseFloat((row[3] || "0").toString().trim()) || 0,
      status: (row[4] || "").toString().trim(),
      approvedByUserId: (row[5] || "").toString().trim(),
      approvedByName: (row[6] || "").toString().trim(),
      approvedBySignatureUrl: (row[7] || "").toString().trim(),
      approvedDate: (row[8] || "").toString().trim(),
      approvalComment: (row[9] || "").toString().trim(),
      totalAmountRequested: (row[10] || "").toString().trim()
        ? parseFloat((row[10] || "0").toString().trim())
        : undefined,
      // ── Audit columns (L..O) ──
      createdBy: (row[11] || "").toString().trim() || undefined,
      createdAt: (row[12] || "").toString().trim() || undefined,
      updatedBy: (row[13] || "").toString().trim() || undefined,
      updatedAt: (row[14] || "").toString().trim() || undefined,
      returnDate: (row[15] || "").toString().trim() || undefined,
      returnEvidenceFileId: (row[16] || "").toString().trim() || undefined,
      returnEvidenceName: (row[17] || "").toString().trim() || undefined,
      returnUpdatedBy: (row[18] || "").toString().trim() || undefined,
      returnUpdatedAt: (row[19] || "").toString().trim() || undefined,
    }))
    .filter((entry) => entry.liquidationId.length > 0);
}

/** Maps one `ReceiptItems` row (A:AH). */
function parseReceiptRow(row: string[]): ReceiptItem {
  const parseStr = (idx: number) =>
    (row[idx] || "").toString().trim() || undefined;
  const parseNum = (idx: number) => {
    const str = (row[idx] || "").toString().trim();
    if (!str) return undefined;
    const val = parseFloat(str);
    return isNaN(val) ? undefined : val;
  };

  return {
    receiptItemId: (row[0] || "").toString().trim(),
    liquidationId: (row[1] || "").toString().trim(),
    date: (row[2] || "").toString().trim(),
    description: (row[3] || "").toString().trim(),
    category: (row[4] || "").toString().trim(),
    amount: parseFloat((row[5] || "0").toString().trim()) || 0,
    receiptImageUrl: (row[6] || "").toString().trim(),
    siNumber: parseStr(7),
    siDate: parseStr(8),
    drNumber: parseStr(9),
    drDate: parseStr(10),
    crNumber: parseStr(11),
    crDate: parseStr(12),
    bsNumber: parseStr(13),
    bsDate: parseStr(14),
    orNumber: parseStr(15),
    orDate: parseStr(16),
    othersDate: parseStr(17),
    refNo: parseStr(18),
    tin: parseStr(19),
    supplierName: parseStr(20),
    address: parseStr(21),
    checkNo: parseStr(22),
    cvNo: parseStr(23),
    particulars: parseStr(24),
    grossAmount: parseNum(25),
    vat: parseNum(26),
    ewt: parseNum(27),
    // ── Audit columns (AC..AF) ──
    createdBy: parseStr(28),
    createdAt: parseStr(29),
    updatedBy: parseStr(30),
    updatedAt: parseStr(31),
    ftiControlNo: parseStr(32),
    noReceiptNumber: parseStr(33)?.toUpperCase() === "TRUE" || undefined,
    nonVatReason: parseStr(34),
    nonVatConfirmedBy: parseStr(35),
    nonVatConfirmedAt: parseStr(36),
  };
}

async function getAllReceiptItemsRaw(): Promise<ReceiptItem[]> {
  const rows = isPostgresBackend()
    ? await sheetRowsForRange(RANGE_RECEIPT_ITEMS)
    : (await (await getSheetsClient()).spreadsheets.values.get({
        spreadsheetId: await getDatabaseSpreadsheetId(),
        range: RANGE_RECEIPT_ITEMS,
      })).data.values || [];
  return rows
    .map((row) => parseReceiptRow(row))
    .filter((entry) => entry.receiptItemId.length > 0);
}

// ── Public readers ──

export async function getAllLiquidations(): Promise<Liquidation[]> {
  const cacheKey = "liq:liquidations";
  const cached = cacheGet<Liquidation[]>(cacheKey);
  if (cached !== undefined) return cached;
  const liquidations = await getAllLiquidationsRaw();
  cacheSet(cacheKey, liquidations);
  return liquidations;
}

export async function getAllReceiptItems(): Promise<ReceiptItem[]> {
  const cacheKey = "liq:receiptItems";
  const cached = cacheGet<ReceiptItem[]>(cacheKey);
  if (cached !== undefined) return cached;
  const items = await getAllReceiptItemsRaw();
  cacheSet(cacheKey, items);
  return items;
}

export async function getLiquidationsByUser(
  userId: string,
): Promise<Liquidation[]> {
  const all = await getAllLiquidations();
  return all.filter((entry) => entry.userId === userId.trim());
}

export async function getLiquidationById(
  liquidationId: string,
): Promise<Liquidation | undefined> {
  const all = await getAllLiquidations();
  return all.find((entry) => entry.liquidationId === liquidationId);
}

/**
 * Reads a single liquidation directly from the sheet, bypassing the TTL cache.
 * Used by write paths immediately after creating a row, because the warm cache
 * can lag behind the just-appended row (Google Sheets eventual consistency),
 * which otherwise surfaces as a spurious "Liquidation ... not found" on the
 * next request (e.g. add-item right after create for an "Other" liquidation).
 */
export async function getLiquidationByIdFresh(
  liquidationId: string,
): Promise<Liquidation | undefined> {
  const all = await getAllLiquidationsRaw();
  return all.find((entry) => entry.liquidationId === liquidationId);
}

/**
 * Read a liquidation for a write operation using a cache-bypassing read, with a
 * longer retry + backoff to absorb Google Sheets' eventual-consistency delay
 * right after a create/append. Throws a clear error (with diagnostics) only if
 * it still cannot be found.
 */
async function readLiquidationForWrite(
  liquidationId: string,
  attempts = 6,
): Promise<Liquidation> {
  const delaysMs = [0, 100, 200, 400, 800, 1000];
  for (let i = 0; i < attempts; i++) {
    const liquidation = await getLiquidationByIdFresh(liquidationId);
    if (liquidation) return liquidation;
    if (i < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, delaysMs[i] ?? 400));
    }
  }
  // Diagnostics: log what the sheet actually contains so we can tell whether
  // the row was appended but is unmapped/unreadable vs. genuinely absent.
  try {
    const spreadsheetId = await getDatabaseSpreadsheetId();
    const sheets = await getSheetsClient();
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: RANGE_LIQUIDATIONS,
    });
    const rows = res.data.values || [];
    console.error(
      `[liquidation] NOT FOUND ${liquidationId} after ${attempts} fresh reads. ` +
        `Liquidations sheet has ${rows.length} data rows. ` +
        `Any-column match: ${rows.some((r) =>
          r.some((cell) => (cell || "").toString().trim() === liquidationId,
          ))}. Column-A ids: ${rows
          .slice(0, 5)
          .map((r) => (r[0] || "").toString().trim())
          .join(", ")}...`,
    );
  } catch (diagError) {
    console.error(
      `[liquidation] NOT FOUND ${liquidationId} — diagnostics unavailable:`,
      diagError,
    );
  }
  throw new Error(`Liquidation ${liquidationId} not found.`);
}

/** Liquidation joined with its receipt items (for the history page). */
export async function getLiquidationFull(
  liquidationId: string,
): Promise<LiquidationFull | null> {
  const [liquidation, items] = await Promise.all([
    getLiquidationById(liquidationId),
    getAllReceiptItems(),
  ]);
  if (!liquidation) return null;
  return {
    ...liquidation,
    items: items.filter((item) => item.liquidationId === liquidationId),
  };
}

/**
 * Returns the user's liquidation (with its receipt items) for a given FTI
 * ControlNo. Enforces the data relation: one FTI control no → one liquidation,
 * and one liquidation → many receipt items.
 */
export async function getLiquidationFullByControlNoForUser(
  userId: string,
  controlNo: string,
): Promise<LiquidationFull | undefined> {
  const [liquidations, items] = await Promise.all([
    getLiquidationsByUser(userId.trim()),
    getAllReceiptItems(),
  ]);
  const liquidation = liquidations.find(
    (entry) =>
      entry.controlNo === (controlNo || "").toString().trim() &&
      entry.userId === userId.trim(),
  );
  if (!liquidation) return undefined;
  return {
    ...liquidation,
    items: items.filter(
      (item) => item.liquidationId === liquidation.liquidationId,
    ),
  };
}

export async function getLiquidationsFullByUser(
  userId: string,
): Promise<LiquidationFull[]> {
  const [liquidations, items] = await Promise.all([
    getLiquidationsByUser(userId),
    getAllReceiptItems(),
  ]);
  return liquidations.map((liquidation) => ({
    ...liquidation,
    items: items.filter(
      (item) => item.liquidationId === liquidation.liquidationId,
    ),
  }));
}

// ── Validation ──
/** The technician's own fields: C:AB, AH, AI. AG and AJ:AK are server-owned. */
function receiptFingerprint(item: ReceiptItemInput): string {
  // Reference dates are derived, so rows saved under an older rule still match.
  const row = mapReceiptItemToRow({ ...withReceiptReferenceDates(item), receiptItemId: "", liquidationId: "", receiptImageUrl: item.receiptImageUrl || "" });
  return JSON.stringify([...row.slice(2, 28), row[33], row[34]]);
}

/** Unchanged receipts keep their manager confirmation; each stored one is used once. */
function carryConfirmations(items: ReceiptItemInput[], existing: ReceiptItem[]) {
  const available = existing.map((item) => ({ key: receiptFingerprint(item), item }));
  return items.map((item) => {
    const index = available.findIndex((entry) => entry.key === receiptFingerprint(item));
    const match = index === -1 ? undefined : available.splice(index, 1)[0].item;
    return { nonVatConfirmedBy: match?.nonVatConfirmedBy, nonVatConfirmedAt: match?.nonVatConfirmedAt };
  });
}
// Categories are no longer restricted to the legacy hardcoded list. The
// liquidation form sources them dynamically from the Miscellaneous sheet
// (same as the FTI page). Hardcoding the old set caused updates with new
// categories (e.g. "Meal Allowance", "Emergency Cash") to fail — after
// rows had already been deleted — permanently losing receipt data.
function validateItems(items: ReceiptItemInput[], existingItems: ReceiptItemInput[] = []): ReceiptItemInput[] {
  if (!items || items.length === 0) {
    throw new Error("At least one receipt item is required.");
  }

  // Match persisted receipts by their stored business fields, consuming each
  // match once so duplicating an incomplete legacy receipt cannot bypass checks.
  const unchanged = existingItems.map(receiptFingerprint);
  for (const [index, item] of items.entries()) {
    const match = unchanged.indexOf(receiptFingerprint(item));
    if (match !== -1) {
      unchanged.splice(match, 1);
      continue;
    }
    const error = getVatVendorError([item]) || getVatReferenceError([item]) || getReferenceRequiredError([item]) || getNonVatReasonError([item]);
    if (error) throw new Error(error.replace("Receipt item 1:", `Receipt item ${index + 1}:`));
  }

  return items.map((original) => {
    const item = withReceiptReferenceDates(original);
    const category = (item.category || "").toString().trim();
    if (!category) {
      throw new Error("Category is required for every receipt item.");
    }
    const amount = parseFloat(String(item.amount));
    if (isNaN(amount) || amount < 0) {
      throw new Error("Amount must be a non-negative number.");
    }
    if (!item.date) {
      throw new Error("Date is required for every receipt item.");
    }
    if (!item.description || !item.description.trim()) {
      throw new Error("Description is required for every receipt item.");
    }

    const sanitizeText = (val?: string) => {
      const trimmed = (val || "").toString().trim();
      return trimmed ? trimmed.toUpperCase() : undefined;
    };

    const sanitizeDate = (val?: string) => {
      const trimmed = (val || "").toString().trim();
      return trimmed ? trimmed : undefined;
    };

    const sanitizeNum = (val?: number | string) => {
      if (val === undefined || val === null || val === "") return undefined;
      const parsed = parseFloat(String(val));
      if (isNaN(parsed) || parsed < 0) return undefined;
      return Math.round(parsed * 100) / 100;
    };

    return {
      date: item.date,
      description: item.description.trim().toUpperCase(),
      category,
      amount: Math.round(amount * 100) / 100,
      receiptImageUrl: (item.receiptImageUrl || "").trim(),
      siNumber: sanitizeText(item.siNumber),
      siDate: sanitizeDate(item.siDate),
      drNumber: sanitizeText(item.drNumber),
      drDate: sanitizeDate(item.drDate),
      crNumber: sanitizeText(item.crNumber),
      crDate: sanitizeDate(item.crDate),
      bsNumber: sanitizeText(item.bsNumber),
      bsDate: sanitizeDate(item.bsDate),
      orNumber: sanitizeText(item.orNumber),
      orDate: sanitizeDate(item.orDate),
      othersDate: sanitizeDate(item.othersDate),
      refNo: sanitizeText(item.refNo),
      tin: sanitizeText(item.tin),
      supplierName: sanitizeText(item.supplierName),
      address: sanitizeText(item.address),
      checkNo: sanitizeText(item.checkNo),
      cvNo: sanitizeText(item.cvNo),
      particulars: (item.particulars || "").toString().trim() || undefined,
      grossAmount: sanitizeNum(item.grossAmount),
      vat: sanitizeNum(item.vat),
      ewt: sanitizeNum(item.ewt),
      noReceiptNumber: (item.noReceiptNumber === true && !hasDocumentReference(item)) || undefined,
      nonVatReason: Number(item.vat) > 0 ? undefined : (item.nonVatReason || "").trim() || undefined,
    };
  });
}

function mapReceiptItemToRow(
  item: ReceiptItem,
  updatedBy = "System",
  updatedAt = new Date().toISOString(),
  createdBy = updatedBy,
  createdAt = updatedAt,
  // PostgreSQL stores the text as typed: only the Sheets text() apostrophe is left out.
  sheetsText = true,
): string[] {
  // The apostrophe keeps leading zeros: USER_ENTERED would turn "000123" into 123.
  const text = (value?: string) => (value ? (sheetsText ? `'${value}` : value) : "");
  return [
    item.receiptItemId,
    item.liquidationId,
    item.date,
    item.description,
    item.category,
    String(item.amount),
    item.receiptImageUrl || "",
    text(item.siNumber),
    item.siDate || "",
    text(item.drNumber),
    item.drDate || "",
    text(item.crNumber),
    item.crDate || "",
    text(item.bsNumber),
    item.bsDate || "",
    text(item.orNumber),
    item.orDate || "",
    item.othersDate || "",
    text(item.refNo),
    text(item.tin),
    item.supplierName || "",
    item.address || "",
    text(item.checkNo),
    text(item.cvNo),
    item.particulars || "",
    item.grossAmount !== undefined && item.grossAmount !== null
      ? String(item.grossAmount)
      : "",
    item.vat !== undefined && item.vat !== null ? String(item.vat) : "",
    item.ewt !== undefined && item.ewt !== null ? String(item.ewt) : "",
    // ── Audit columns (AC..AF) ──
    createdBy, // AC CreatedBy
    createdAt, // AD CreatedAt
    updatedBy, // AE UpdatedBy
    updatedAt, // AF UpdatedAt
    item.ftiControlNo || "", // AG FTIControlNo
    item.noReceiptNumber ? "TRUE" : "", // AH NoReceiptNumber
    item.nonVatReason || "", // AI NonVatReason
    item.nonVatConfirmedBy || "", // AJ NonVatConfirmedBy
    item.nonVatConfirmedAt || "", // AK NonVatConfirmedAt
  ];
}

// ── Writers ──

/**
 * Creates the Liquidations parent row with status SAVED. Called the first
 * time the technician clicks "Add Item" for a ControlNo. Subsequent "Add
 * Item" clicks append receipt items to the ReceiptItems sheet instead.
 */
export async function createLiquidationDraft(input: {
  userId: string;
  controlNo: string;
  /** Manually entered amount for "Other" (no ControlNo) liquidations. Ignored when a ControlNo exists. */
  totalAmountRequested?: number;
}): Promise<Liquidation> {
  if (isPostgresBackend()) {
    return inTransaction(currentActor() ?? input.userId, async () => {
      await txQuery("select pg_advisory_xact_lock(hashtext('aic:liquidation'))");
      const controlNo = (input.controlNo || "").toString().trim();
      if (controlNo) {
        const existing = (await getLiquidationsByUser(input.userId)).find((entry) =>
          entry.controlNo === controlNo && ["SAVED", "REQUESTED_FOR_CHANGE"].includes(entry.status.toUpperCase()));
        if (existing) return existing;
      }
      let totalAmountRequested: number | undefined;
      if (controlNo) {
        const { getAllFTIRequests } = await import("@/lib/ftiSheets");
        const requests = await getAllFTIRequests().catch(() => []);
        totalAmountRequested = requests.find((request) => request.controlNo === controlNo)?.totalAmount;
      } else {
        const manual = parseFloat(String(input.totalAmountRequested ?? "0"));
        totalAmountRequested = isNaN(manual) || manual < 0 ? 0 : manual;
      }
      const now = new Date().toISOString();
      const liquidation: Liquidation = {
        liquidationId: generateUUID(), controlNo, userId: input.userId,
        totalAmount: 0, totalAmountRequested, status: "SAVED",
        createdBy: input.userId, createdAt: now, updatedBy: input.userId, updatedAt: now,
      };
      const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
      await upsertSheetRows(LIQUIDATIONS_SHEET,
        ["LiquidationId", "ControlNo", "UserId", "TotalAmount", "Status", "TotalAmountRequested",
          "CreatedBy", "CreatedAt", "UpdatedBy", "UpdatedAt"],
        [[liquidation.liquidationId, controlNo, input.userId, 0, "SAVED", totalAmountRequested,
          input.userId, now, input.userId, now]],
      );
      invalidateLiquidationCache();
      return liquidation;
    });
  }
  // Enforce one FTI ControlNo → one liquidation. If the technician already
  // has an EDITABLE liquidation for this ControlNo, return it instead of
  // creating a duplicate parent row (this is the source of the original bug
  // where re-selecting an FTI showed an empty receipt list).
  //
  // IMPORTANT: only reuse a draft that can still accept items. For "Other"
  // (no-ControlNo) liquidations, controlNo is "" and it is shared by every
  // "Other" liquidation — reusing a SUBMITTED/APPROVED one here caused
  // addReceiptItems to reject ("liquidation status is SUBMITTED") and
  // surface as a 400 on a brand-new liquidation. So we only return an
  // existing row when it is still editable.
  //
  // CRITICAL: the reuse below is ONLY valid when there is a real, unique FTI
  // ControlNo. For empty ControlNo ("Other") we ALWAYS create a fresh SAVED
  // draft below rather than reusing, because "" is shared by every "Other".
  const controlNo = (input.controlNo || "").toString().trim();
  // ── Reuse (FTI-linked only) ──
  if (controlNo) {
    const existing = (await getLiquidationsByUser(input.userId)).find(
      (entry) =>
        entry.controlNo === controlNo &&
        ["SAVED", "REQUESTED_FOR_CHANGE"].includes(
          (entry.status || "").toUpperCase(),
        ),
    );
    if (existing) return existing;
  }

  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();

  // When a ControlNo exists the TotalAmountRequested comes from the FTI's
  // TotalAmount. Otherwise it is manually provided by the user.
  let totalAmountRequested: number | undefined;
  if (controlNo) {
    const { getAllFTIRequests } = await import("@/lib/ftiSheets");
    const requests = await getAllFTIRequests().catch(() => []);
    const matched = requests.find((r) => r.controlNo === controlNo);
    totalAmountRequested = matched?.totalAmount ?? undefined;
  } else {
    const manual = parseFloat(String(input.totalAmountRequested ?? "0"));
    totalAmountRequested = isNaN(manual) || manual < 0 ? 0 : manual;
  }

  const now = new Date().toISOString();
  const liquidation: Liquidation = {
    liquidationId: generateUUID(),
    controlNo: (input.controlNo || "").toString().trim(),
    userId: input.userId,
    totalAmount: 0,
    totalAmountRequested,
    status: "SAVED",
    createdBy: input.userId,
    createdAt: now,
    updatedBy: input.userId,
    updatedAt: now,
  };

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!A:O`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [
        [
          liquidation.liquidationId,
          liquidation.controlNo,
          liquidation.userId,
          String(liquidation.totalAmount),
          liquidation.status,
          "",
          "",
          "",
          "",
          "",
          totalAmountRequested !== undefined
            ? String(totalAmountRequested)
            : "",
          liquidation.createdBy,
          liquidation.createdAt,
          liquidation.updatedBy,
          liquidation.updatedAt,
        ],
      ],
    },
  });

  invalidateLiquidationCache();
  return liquidation;
}

/**
 * Updates TotalAmountRequested (column K) for a liquidation. Used to persist
 * the manual amount for "Other" liquidations or to sync from the FTI once a
 * ControlNo is later assigned.
 */
export async function updateLiquidationRequestedAmount(
  liquidationId: string,
  totalAmountRequested: number,
  updatedBy = "System",
): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? updatedBy, async () => {
      const [liquidation] = await txQuery<{ user_id: string; status: string }>(
        "select user_id, status from aic.liquidations where liquidation_id = $1 for update", [liquidationId],
      );
      if (!liquidation) throw new Error(`Liquidation ${liquidationId} not found`);
      if (liquidation.user_id !== updatedBy) throw new Error("You can only update your own liquidation.");
      if (!["SAVED", "REQUESTED_FOR_CHANGE"].includes(liquidation.status.toUpperCase())) {
        throw new Error("The cash advance can only be changed before approval.");
      }
      const safe = Math.max(0, parseFloat(String(totalAmountRequested)) || 0);
      await txQuery(
        "update aic.liquidations set total_amount_requested = $2, updated_by = $3, updated_at = $4 where liquidation_id = $1",
        [liquidationId, safe, updatedBy, new Date().toISOString()],
      );
      invalidateLiquidationCache();
    });
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const all = await getAllLiquidationsRaw();
  const idx = all.findIndex((entry) => entry.liquidationId === liquidationId);
  if (idx === -1) throw new Error(`Liquidation ${liquidationId} not found`);
  if (all[idx].userId !== updatedBy) throw new Error("You can only update your own liquidation.");
  if (!["SAVED", "REQUESTED_FOR_CHANGE"].includes(all[idx].status.toUpperCase())) {
    throw new Error("The cash advance can only be changed before approval.");
  }
  const sheets = await getSheetsClient();
  const safe = Math.max(0, parseFloat(String(totalAmountRequested)) || 0);
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!K${idx + 2}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[String(safe)]] },
  });
  await touchLiquidationAuditColumns(idx + 2, updatedBy);
  invalidateLiquidationCache();
}

/**
 * Appends receipt items (ReceiptItems sheet) for a SAVED liquidation and
 * recomputes the parent TotalAmount (Liquidations column D).
 */
export async function addReceiptItems(
  liquidationId: string,
  itemsToAdd: ReceiptItemInput[],
  updatedBy = "System",
): Promise<{ liquidation: Liquidation; added: ReceiptItem[] }> {
  const liquidation = await readLiquidationForWrite(liquidationId);
  const status = (liquidation.status || "SAVED").toUpperCase();
  if (!["SAVED", "REQUESTED_FOR_CHANGE"].includes(status)) {
    throw new Error(
      `Cannot add items: liquidation status is "${liquidation.status}".`,
    );
  }

  const validItems = validateItems(itemsToAdd);
  const who = updatedBy || "System";
  const now = new Date().toISOString();
  const added: ReceiptItem[] = validItems.map((item) => ({
    receiptItemId: generateUUID(),
    liquidationId,
    date: item.date,
    description: item.description,
    category: item.category,
    amount: item.amount,
    receiptImageUrl: item.receiptImageUrl || "",
    siNumber: item.siNumber,
    siDate: item.siDate,
    drNumber: item.drNumber,
    drDate: item.drDate,
    crNumber: item.crNumber,
    crDate: item.crDate,
    bsNumber: item.bsNumber,
    bsDate: item.bsDate,
    orNumber: item.orNumber,
    orDate: item.orDate,
    othersDate: item.othersDate,
    refNo: item.refNo,
    tin: item.tin,
    supplierName: item.supplierName,
    address: item.address,
    checkNo: item.checkNo,
    cvNo: item.cvNo,
    particulars: item.particulars,
    grossAmount: item.grossAmount,
    vat: item.vat,
    ewt: item.ewt,
    ftiControlNo: liquidation.controlNo,
    noReceiptNumber: item.noReceiptNumber,
    nonVatReason: item.nonVatReason,
  }));

  if (isPostgresBackend()) {
    return inTransaction(currentActor() ?? who, async () => {
      const [parent] = await txQuery<{ status: string }>(
        "select status from aic.liquidations where liquidation_id = $1 for update", [liquidationId],
      );
      if (!parent) throw new Error("Liquidation not found.");
      if (!["SAVED", "REQUESTED_FOR_CHANGE"].includes(parent.status.toUpperCase())) {
        throw new Error(`Cannot add items: liquidation status is "${parent.status}".`);
      }
      const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
      const { SHEET_COLUMNS } = await import("@/lib/db/sheetColumns.generated");
      await upsertSheetRows(RECEIPT_ITEMS_SHEET, SHEET_COLUMNS.ReceiptItems.headers,
        added.map((item) => mapReceiptItemToRow(item, who, now, who, now, false)));
      const [{ total }] = await txQuery<{ total: string }>(
        "select coalesce(sum(coalesce(gross_amount, amount, 0)), 0)::text total from aic.receipt_items where liquidation_id = $1",
        [liquidationId],
      );
      await txQuery(
        "update aic.liquidations set total_amount = $2, updated_by = $3, updated_at = $4 where liquidation_id = $1",
        [liquidationId, total, who, now],
      );
      invalidateLiquidationCache();
      return { liquidation, added };
    });
  }

  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${RECEIPT_ITEMS_SHEET}!A:AK`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: added.map((it) => mapReceiptItemToRow(it, who, now)),
    },
  });

  // Use cache-bypassing reads for the recompute so the just-appended item and
  // parent row are always included regardless of the TTL cache state.
  invalidateLiquidationCache();
  const allItems = await getAllReceiptItemsRaw();
  const total = allItems
    .filter((item) => item.liquidationId === liquidationId)
    .reduce((sum, item) => sum + (item.grossAmount ?? item.amount ?? 0), 0);

  const all = await getAllLiquidationsRaw();
  const idx = all.findIndex((entry) => entry.liquidationId === liquidationId);
  if (idx >= 0) {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${LIQUIDATIONS_SHEET}!D${idx + 2}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[String(total)]] },
    });
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${LIQUIDATIONS_SHEET}!N${idx + 2}:O${idx + 2}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[who, now]] },
    });
  }

  invalidateLiquidationCache();
  const refreshed = all.find(
    (entry) => entry.liquidationId === liquidationId,
  );
  if (!refreshed) throw new Error("Failed to reload liquidation.");
  return { liquidation: refreshed, added };
}

/**
 * Replaces all receipt items of a liquidation with the given list and
 * recomputes the parent TotalAmount. Only SAVED / REQUESTED_FOR_CHANGE
 * liquidations can be edited.
 */
export async function replaceReceiptItems(
  liquidationId: string,
  itemsToSave: ReceiptItemInput[],
  updatedBy = "System",
): Promise<Liquidation> {
  const liquidation = await readLiquidationForWrite(liquidationId);
  const status = (liquidation.status || "SAVED").toUpperCase();
  if (!["SAVED", "REQUESTED_FOR_CHANGE"].includes(status)) {
    throw new Error(
      `Cannot edit items: liquidation status is "${liquidation.status}".`,
    );
  }

  // IMPORTANT: Validate BEFORE deleting any existing rows. If validation
  // fails we must abort with the old data still intact, never wipe rows
  // first (that caused permanent receipt-data loss on failed updates).
  const existingItems = (await getAllReceiptItemsRaw()).filter(
    (item) => item.liquidationId === liquidationId,
  );
  const validItems = itemsToSave.length > 0 ? validateItems(itemsToSave, existingItems) : [];
  const confirmations = carryConfirmations(validItems, existingItems);

  if (isPostgresBackend()) {
    const who = updatedBy || "System";
    const now = new Date().toISOString();
    return inTransaction(currentActor() ?? who, async () => {
      const [parent] = await txQuery<{ status: string }>(
        "select status from aic.liquidations where liquidation_id = $1 for update", [liquidationId],
      );
      if (!parent) throw new Error("Liquidation not found.");
      if (!["SAVED", "REQUESTED_FOR_CHANGE"].includes(parent.status.toUpperCase())) {
        throw new Error(`Cannot edit items: liquidation status is "${parent.status}".`);
      }
      await txQuery("delete from aic.receipt_items where liquidation_id = $1", [liquidationId]);
      if (validItems.length) {
        const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
        const { SHEET_COLUMNS } = await import("@/lib/db/sheetColumns.generated");
        const rows = validItems.map((item, index) => mapReceiptItemToRow({
          ...item, receiptItemId: generateUUID(), liquidationId,
          receiptImageUrl: item.receiptImageUrl || "",
          ftiControlNo: liquidation.controlNo,
          ...confirmations[index],
        }, who, now, liquidation.createdBy || who, liquidation.createdAt || now, false));
        await upsertSheetRows(RECEIPT_ITEMS_SHEET, SHEET_COLUMNS.ReceiptItems.headers, rows);
      }
      const [{ total }] = await txQuery<{ total: string }>(
        "select coalesce(sum(coalesce(gross_amount, amount, 0)), 0)::text total from aic.receipt_items where liquidation_id = $1",
        [liquidationId],
      );
      await txQuery(
        "update aic.liquidations set total_amount = $2, updated_by = $3, updated_at = $4 where liquidation_id = $1",
        [liquidationId, total, who, now],
      );
      invalidateLiquidationCache();
      return liquidation;
    });
  }

  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();
  const who = updatedBy || "System";
  const now = new Date().toISOString();

  const receiptRes = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: RANGE_RECEIPT_ITEMS,
  });
  const receiptRows = receiptRes.data.values || [];
  const rowNumbers: number[] = [];
  receiptRows.forEach((row, i) => {
    if ((row[1] || "").toString().trim() === liquidationId) {
      rowNumbers.push(i + 2);
    }
  });
  await deleteSheetRows(RECEIPT_ITEMS_SHEET, rowNumbers);

  if (validItems.length > 0) {
    const who = updatedBy || "System";
  const now = new Date().toISOString();
  const added: ReceiptItem[] = validItems.map((item, index) => ({
      receiptItemId: generateUUID(),
      liquidationId,
      date: item.date,
      description: item.description,
      category: item.category,
      amount: item.amount,
      receiptImageUrl: item.receiptImageUrl || "",
      siNumber: item.siNumber,
      siDate: item.siDate,
      drNumber: item.drNumber,
      drDate: item.drDate,
      crNumber: item.crNumber,
      crDate: item.crDate,
      bsNumber: item.bsNumber,
      bsDate: item.bsDate,
      orNumber: item.orNumber,
      orDate: item.orDate,
      othersDate: item.othersDate,
      refNo: item.refNo,
      tin: item.tin,
      supplierName: item.supplierName,
      address: item.address,
      checkNo: item.checkNo,
      cvNo: item.cvNo,
      particulars: item.particulars,
      grossAmount: item.grossAmount,
      vat: item.vat,
      ewt: item.ewt,
      ftiControlNo: liquidation.controlNo,
      noReceiptNumber: item.noReceiptNumber,
      nonVatReason: item.nonVatReason,
      ...confirmations[index],
    }));
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${RECEIPT_ITEMS_SHEET}!A:AK`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: added.map((it) =>
          mapReceiptItemToRow(
            it,
            who,
            now,
            liquidation.createdBy || who,
            liquidation.createdAt || now,
          ),
        ),
      },
    });
  }

  const allItems = await getAllReceiptItemsRaw();
  const total = allItems
    .filter((item) => item.liquidationId === liquidationId)
    .reduce((sum, item) => sum + (item.grossAmount ?? item.amount ?? 0), 0);
  const all = await getAllLiquidationsRaw();
  const idx = all.findIndex((entry) => entry.liquidationId === liquidationId);
  if (idx >= 0) {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${LIQUIDATIONS_SHEET}!D${idx + 2}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[String(total)]] },
    });
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${LIQUIDATIONS_SHEET}!N${idx + 2}:O${idx + 2}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[who, now]] },
    });
  }

  invalidateLiquidationCache();
  const refreshed = all.find(
    (entry) => entry.liquidationId === liquidationId,
  );
  if (!refreshed) throw new Error("Failed to reload liquidation.");
  return refreshed;
}

type ReceiptSpan = [string, string, number, number]; // first column letter, last column letter, first index, last index

/** The ReceiptItems cells a reference correction may write. Money cells only when VAT was switched, never from a re-parsed display value. */
function receiptUpdateSpans({ vatSwitched, derivedGross }: { vatSwitched: boolean; derivedGross: boolean }): ReceiptSpan[] {
  return [
    ["C", "C", 2, 2],
    ...(vatSwitched ? [["F", "F", 5, 5] as ReceiptSpan] : []),
    ["H", "X", 7, 23],
    ...(derivedGross ? [["Z", "Z", 25, 25] as ReceiptSpan] : []),
    ...(vatSwitched ? [["AA", "AA", 26, 26] as ReceiptSpan] : []),
    ["AE", "AF", 30, 31], ["AH", "AH", 33, 33],
    ...(vatSwitched ? [["AI", "AK", 34, 36] as ReceiptSpan] : []),
  ];
}

/** Validates and builds every change before anything is written. `rows` must be unfiltered (index + 2 is the row). */
function buildReferenceChanges(rows: string[][], liquidationId: string, edits: ReferenceEdit[], updatedBy: string, now: string) {
  return edits.map((edit) => {
    const index = rows.findIndex((row) => {
      const stored = parseReceiptRow(row);
      return stored.receiptItemId === edit.receiptItemId && stored.liquidationId === liquidationId;
    });
    if (index === -1) throw new Error("Receipt not found in this liquidation. Reload and try again.");
    const before = parseReceiptRow(rows[index]);
    const item = applyReferenceEdit(before, edit);
    const vatSwitched = edit.vatApplied !== Number(before.vat) > 0;
    // Switching VAT off here is itself the Admin/CFO's Non-VAT decision.
    if (vatSwitched) {
      item.nonVatReason = edit.vatApplied ? undefined : CORRECTED_NON_VAT_REASON;
      item.nonVatConfirmedBy = edit.vatApplied ? undefined : updatedBy;
      item.nonVatConfirmedAt = edit.vatApplied ? undefined : now;
    }
    return {
      rowNumber: index + 2,
      item,
      vatSwitched,
      derivedGross: before.grossAmount === undefined && item.grossAmount !== undefined,
    };
  });
}

/**
 * Corrects references, date and VAT on an APPROVED liquidation, updating rows in
 * place. Gross, EWT, liquidation totals and status are never written.
 */
export async function updateReceiptReferences(
  liquidationId: string,
  edits: ReferenceEdit[],
  updatedBy: string,
): Promise<ReceiptItem[]> {
  if (isPostgresBackend()) {
    return inTransaction(currentActor() ?? updatedBy, async () => {
      const [parent] = await txQuery<{ status: string }>("select status from aic.liquidations where liquidation_id = $1 for update", [liquidationId]);
      if (!parent) throw new Error(`Liquidation ${liquidationId} not found.`);
      if ((parent.status || "").toUpperCase() !== "APPROVED") throw new Error("References can only be edited here on approved liquidations.");
      const now = new Date().toISOString();
      const changes = buildReferenceChanges(await sheetRowsForRange(RANGE_RECEIPT_ITEMS), liquidationId, edits, updatedBy, now);
      const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
      const { SHEET_COLUMNS } = await import("@/lib/db/sheetColumns.generated");
      const headers = SHEET_COLUMNS.ReceiptItems.headers;
      for (const change of changes) {
        const cells = mapReceiptItemToRow(change.item, updatedBy, now, updatedBy, now, false);
        const indices = [0, ...receiptUpdateSpans(change).flatMap(([, , start, end]) => Array.from({ length: end - start + 1 }, (_, i) => start + i))];
        await upsertSheetRows(RECEIPT_ITEMS_SHEET, indices.map((i) => headers[i]), [indices.map((i) => cells[i])]);
      }
      invalidateLiquidationCache();
      return changes.map(({ item }) => item);
    });
  }
  const liquidation = await readLiquidationForWrite(liquidationId);
  if ((liquidation.status || "").toUpperCase() !== "APPROVED") {
    throw new Error("References can only be edited here on approved liquidations.");
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();
  // Unfiltered read: array index + 2 must stay the sheet row number.
  const rows = (await sheets.spreadsheets.values.get({ spreadsheetId, range: RANGE_RECEIPT_ITEMS })).data.values || [];
  const now = new Date().toISOString();

  const changes = buildReferenceChanges(rows, liquidationId, edits, updatedBy, now);

  const data = changes.flatMap(({ rowNumber, item, vatSwitched, derivedGross }) => {
    const cells = mapReceiptItemToRow(item, updatedBy, now);
    return receiptUpdateSpans({ vatSwitched, derivedGross }).map(([from, to, start, end]) => ({
      range: `${RECEIPT_ITEMS_SHEET}!${from}${rowNumber}${from === to ? "" : `:${to}${rowNumber}`}`,
      values: [cells.slice(start, end + 1)],
    }));
  });

  // Another user's save can delete rows and shift these; confirm right before writing.
  const ids = (await sheets.spreadsheets.values.get({ spreadsheetId, range: `${RECEIPT_ITEMS_SHEET}!A2:A` })).data.values || [];
  if (changes.some(({ rowNumber, item }) => (ids[rowNumber - 2]?.[0] || "").toString().trim() !== item.receiptItemId)) {
    throw new Error("The receipts changed while saving. Nothing was saved; please try again.");
  }
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: { valueInputOption: "USER_ENTERED", data },
  });
  invalidateLiquidationCache();
  return changes.map(({ item }) => item);
}

/** Uncached: submit and approve decide on what the sheet holds now. */
async function readReceiptsForDecision(liquidationId: string): Promise<ReceiptItem[]> {
  return (await getAllReceiptItemsRaw()).filter((item) => item.liquidationId === liquidationId);
}

/** One receipt read for a confirm or send-back; array index + 2 is the sheet row. */
async function readNonVatReceipt(liquidationId: string, receiptItemId: string) {
  let status: string;
  let rows: string[][];
  let spreadsheetId = "";
  let sheets: Awaited<ReturnType<typeof getSheetsClient>> | undefined;
  if (isPostgresBackend()) {
    const [liquidation] = await dbQuery<{ status: string | null }>("select status from aic.liquidations where liquidation_id = $1", [liquidationId]);
    status = (liquidation?.status || "").toString().trim().toUpperCase();
    rows = await sheetRowsForRange(RANGE_RECEIPT_ITEMS);
  } else {
    spreadsheetId = await getDatabaseSpreadsheetId();
    sheets = await getSheetsClient();
    // One request for both: approvers click through many receipts against a per-minute read quota.
    const result = await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges: [RANGE_LIQUIDATIONS, RANGE_RECEIPT_ITEMS] });
    const [liquidations, receiptRows] = (result.data.valueRanges || []).map((range) => range.values || []);
    const liquidation = liquidations.slice(1).find((row) => (row[0] || "").toString().trim() === liquidationId);
    status = (liquidation?.[4] || "").toString().trim().toUpperCase();
    rows = receiptRows;
  }
  if (status !== "SUBMITTED") {
    throw new Error("Non-VAT receipts can only be decided on submitted liquidations.");
  }
  const items = rows.map((row) => parseReceiptRow(row));
  const index = items.findIndex((item) => item.receiptItemId === receiptItemId && item.liquidationId === liquidationId);
  if (index === -1) throw new Error("Receipt not found in this liquidation. Reload and try again.");
  const item = items[index];
  if (Number(item.vat) > 0) throw new Error("This receipt has VAT and needs no Non-VAT decision.");
  return { item, rowNumber: index + 2, spreadsheetId, sheets };
}

/** The caller authorizes the user; confirmation values are generated here. */
export async function confirmNonVatReceipt(
  liquidationId: string,
  receiptItemId: string,
  userId: string,
): Promise<{ confirmedBy: string; confirmedAt: string }> {
  if (isPostgresBackend()) {
    return inTransaction(currentActor() ?? userId, async () => {
      // The row lock makes two approvers clicking together confirm once; the second sees the first's decision.
      await txQuery("select 1 from aic.receipt_items where receipt_item_id = $1 for update", [receiptItemId]);
      const { item } = await readNonVatReceipt(liquidationId, receiptItemId);
      const incomplete = getIncompleteReceiptError([item]);
      if (incomplete) {
        throw new Error(`This receipt cannot be confirmed, only sent back. ${incomplete.replace(/^Receipt item 1: /, "")}`);
      }
      if (isNonVatConfirmed(item)) {
        return { confirmedBy: item.nonVatConfirmedBy as string, confirmedAt: item.nonVatConfirmedAt as string };
      }
      const confirmedAt = new Date().toISOString();
      const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
      await upsertSheetRows(RECEIPT_ITEMS_SHEET, ["ReceiptItemId", "NonVatConfirmedBy", "NonVatConfirmedAt"], [[receiptItemId, userId, confirmedAt]]);
      cache.delete("liq:receiptItems"); // Liquidations did not change.
      return { confirmedBy: userId, confirmedAt };
    });
  }
  const { item, rowNumber, spreadsheetId, sheets } = await readNonVatReceipt(liquidationId, receiptItemId);
  if (!sheets) throw new Error("Google Sheets is not available.");
  const incomplete = getIncompleteReceiptError([item]);
  if (incomplete) {
    throw new Error(`This receipt cannot be confirmed, only sent back. ${incomplete.replace(/^Receipt item 1: /, "")}`);
  }
  if (isNonVatConfirmed(item)) {
    return { confirmedBy: item.nonVatConfirmedBy as string, confirmedAt: item.nonVatConfirmedAt as string };
  }
  // Another user's save can delete rows and shift these; confirm right before writing.
  const ids = (await sheets.spreadsheets.values.get({ spreadsheetId, range: `${RECEIPT_ITEMS_SHEET}!A2:A` })).data.values || [];
  if ((ids[rowNumber - 2]?.[0] || "").toString().trim() !== receiptItemId) {
    throw new Error("The receipts changed while saving. Nothing was saved; please try again.");
  }
  const confirmedAt = new Date().toISOString();
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${RECEIPT_ITEMS_SHEET}!AJ${rowNumber}:AK${rowNumber}`,
    valueInputOption: "RAW",
    requestBody: { values: [[userId, confirmedAt]] },
  });
  cache.delete("liq:receiptItems"); // Liquidations did not change.
  return { confirmedBy: userId, confirmedAt };
}

/** Returns the liquidation to the technician, naming the receipt in the comment. */
export async function sendBackNonVatReceipt(
  liquidationId: string,
  receiptItemId: string,
  comment: string,
  userId: string,
): Promise<void> {
  const reason = comment.trim();
  if (!reason) throw new Error("A comment is required to send a receipt back.");
  const { item } = await readNonVatReceipt(liquidationId, receiptItemId);
  const gross = item.grossAmount ?? item.amount + (item.vat || 0) + (item.ewt || 0);
  await updateLiquidationApproval(
    liquidationId, "request_change", userId, undefined, "",
    `Sent back: ${item.date} ${item.description} (\u20b1${gross.toFixed(2)}) - ${reason}`,
  );
}

/** Resolve configured approver for a requester (mirrors FTI). */
export async function resolveApproverForRequester(userId: string): Promise<{
  approverUserId: string;
} | null> {
  try {
    const [{ getApproverForRequester }, { getUsers }] = await Promise.all([
      import("@/lib/userApproverSheets"),
      import("@/lib/userSheets"),
    ]);
    const users = await getUsers().catch(() => []);
    const user = users.find((u) => u.userId === userId);
    if (!user) return null;
    const mapping = await getApproverForRequester(
      userId,
      user.departmentId,
      "LIQUIDATION",
    );
    return mapping ? { approverUserId: mapping.approverUserId } : null;
  } catch {
    return null;
  }
}

/** Update Liquidations status (E). SUBMITTED auto-assigns approver (F). */
export async function updateLiquidationStatus(
  liquidationId: string,
  status: string,
  updatedBy = "System",
): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? updatedBy, async () => {
      const [current] = await txQuery<{ status: string; user_id: string; approved_by_user_id: string | null }>(
        "select status, user_id, approved_by_user_id from aic.liquidations where liquidation_id = $1 for update",
        [liquidationId],
      );
      if (!current) throw new Error(`Liquidation ${liquidationId} not found`);
      if (current.status.toUpperCase() === "APPROVED") throw new Error("Approved liquidations cannot be resubmitted or reopened.");
      let awaitingNonVat = false;
      if (status.toUpperCase() === "SUBMITTED") {
        const receiptItems = await readReceiptsForDecision(liquidationId);
        const incomplete = getIncompleteReceiptError(receiptItems);
        if (incomplete) throw new Error(incomplete);
        awaitingNonVat = receiptItems.some(isAwaitingNonVatConfirmation);
      }
      const now = new Date().toISOString();
      if (status.toUpperCase() === "SUBMITTED" && !current.approved_by_user_id) {
        const { getUsers } = await import("@/lib/userSheets");
        const requester = (await getUsers().catch(() => [])).find((user) => user.userId === current.user_id);
        if (requester?.requiresApproval === false && !awaitingNonVat) {
          await txQuery(
            `update aic.liquidations set status = 'APPROVED', approved_by_user_id = $2,
             approved_by_name = $3, approved_date = $4, updated_by = $5, updated_at = $6
             where liquidation_id = $1`,
            [liquidationId, current.user_id, requester.fullName, now, updatedBy, now],
          );
          invalidateLiquidationCache();
          return;
        }
        const approver = await resolveApproverForRequester(current.user_id);
        if (!approver) throw new Error(
          "No approver is configured for this user. Contact your administrator before submitting.",
        );
        await txQuery(
          "update aic.liquidations set status = $2, approved_by_user_id = $3, updated_by = $4, updated_at = $5 where liquidation_id = $1",
          [liquidationId, status, approver.approverUserId, updatedBy, now],
        );
        invalidateLiquidationCache();
        return;
      }
      await txQuery(
        "update aic.liquidations set status = $2, updated_by = $3, updated_at = $4 where liquidation_id = $1",
        [liquidationId, status, updatedBy, now],
      );
      invalidateLiquidationCache();
    });
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const all = await getAllLiquidationsRaw();
  const idx = all.findIndex((entry) => entry.liquidationId === liquidationId);
  if (idx === -1) throw new Error(`Liquidation ${liquidationId} not found`);
  if (all[idx].status.toUpperCase() === "APPROVED") {
    throw new Error("Approved liquidations cannot be resubmitted or reopened.");
  }
  let awaitingNonVat = false;
  if (status.toUpperCase() === "SUBMITTED") {
    const receiptItems = await readReceiptsForDecision(liquidationId);
    const incomplete = getIncompleteReceiptError(receiptItems);
    if (incomplete) throw new Error(incomplete);
    awaitingNonVat = receiptItems.some(isAwaitingNonVatConfirmation);
  }
  const rowNumber = idx + 2;
  const sheets = await getSheetsClient();
  await touchLiquidationAuditColumns(rowNumber, updatedBy);

  if (status.toUpperCase() === "SUBMITTED") {
    const current = all[idx];
    if (current && !current.approvedByUserId) {
      // Approval exemption: users flagged "does not require approval" have
      // their liquidation auto-approved on submission, without an approver.
      const { getUsers } = await import("@/lib/userSheets");
      const users = await getUsers().catch(() => []);
      const requester = users.find((u) => u.userId === current.userId);

      // Unconfirmed Non-VAT receipts still need a manager, so no exemption.
      if (requester && requester.requiresApproval === false && !awaitingNonVat) {
        const approvedDate = new Date()
          .toISOString()
          .replace("T", " ")
          .slice(0, 19);
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${LIQUIDATIONS_SHEET}!E${rowNumber}`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [["APPROVED"]] },
        });
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${LIQUIDATIONS_SHEET}!F${rowNumber}`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [[current.userId]] },
        });
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${LIQUIDATIONS_SHEET}!G${rowNumber}`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [[requester.fullName]] },
        });
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${LIQUIDATIONS_SHEET}!I${rowNumber}`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [[approvedDate]] },
        });
        invalidateLiquidationCache();
        return;
      }

      const approver = await resolveApproverForRequester(current.userId);
      if (!approver) {
        throw new Error(
          "No approver is configured for this user. Contact your administrator before submitting.",
        );
      }
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${LIQUIDATIONS_SHEET}!E${rowNumber}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [[status]] },
      });
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${LIQUIDATIONS_SHEET}!F${rowNumber}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [[approver.approverUserId]] },
      });
      invalidateLiquidationCache();
      return;
    }
  }

  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!E${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[status]] },
  });
  invalidateLiquidationCache();
}

/** Approve / request-change / reject a liquidation (mirrors FTI). */
export async function updateLiquidationApproval(
  liquidationId: string,
  action: "approve" | "request_change" | "reject",
  approvedByUserId: string,
  approvedByName?: string,
  approvedBySignatureUrl?: string,
  comment?: string,
): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? approvedByUserId, async () => {
      const [current] = await txQuery<{ status: string }>(
        "select status from aic.liquidations where liquidation_id = $1 for update", [liquidationId],
      );
      if (!current) throw new Error(`Liquidation ${liquidationId} not found`);
      if (current.status.toUpperCase() !== "SUBMITTED") {
        throw new Error("Only submitted liquidations can receive an approval decision.");
      }
      if (action === "approve") {
        const blocked = getApprovalBlockError(await readReceiptsForDecision(liquidationId));
        if (blocked) throw new Error(blocked);
      }
      const status = action === "approve" ? "APPROVED" : action === "request_change" ? "REQUESTED_FOR_CHANGE" : "REJECTED";
      const isApprove = action === "approve";
      const now = new Date().toISOString();
      await txQuery(
        `update aic.liquidations set status = $2, approved_by_user_id = $3,
         approved_by_name = $4, approved_by_signature_url = $5, approved_date = $6,
         approval_comment = $7, updated_by = $3, updated_at = $8 where liquidation_id = $1`,
        [liquidationId, status, approvedByUserId, isApprove ? approvedByName || null : null,
          isApprove ? approvedBySignatureUrl || null : null, isApprove ? now : null, comment || null, now],
      );
      invalidateLiquidationCache();
    });
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const all = await getAllLiquidationsRaw();
  const idx = all.findIndex((entry) => entry.liquidationId === liquidationId);
  if (idx === -1) throw new Error(`Liquidation ${liquidationId} not found`);
  if (all[idx].status.toUpperCase() !== "SUBMITTED") {
    throw new Error("Only submitted liquidations can receive an approval decision.");
  }
  if (action === "approve") {
    const blocked = getApprovalBlockError(await readReceiptsForDecision(liquidationId));
    if (blocked) throw new Error(blocked);
  }
  const rowNumber = idx + 2;
  const sheets = await getSheetsClient();

  const status =
    action === "approve"
      ? "APPROVED"
      : action === "request_change"
        ? "REQUESTED_FOR_CHANGE"
        : "REJECTED";
  const dateApproved = new Date().toISOString().replace("T", " ").slice(0, 19);
  const isApprove = action === "approve";

  // Retain the actual deciding approver, including a BOD override, for return visibility.
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!F${rowNumber}`,
    valueInputOption: "RAW",
    requestBody: { values: [[approvedByUserId]] },
  });

  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!E${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[status]] },
  });
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!G${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[isApprove ? approvedByName || "" : ""]] },
  });
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!H${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[isApprove ? approvedBySignatureUrl || "" : ""]] },
  });
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!I${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[isApprove ? dateApproved : ""]] },
  });
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!J${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[comment || ""]] },
  });
  await touchLiquidationAuditColumns(rowNumber, approvedByUserId);

  invalidateLiquidationCache();
}

/**
 * Updates the ControlNo (column B) on an existing liquidation. Allows the
 * user to fix a mistake where they created a liquidation with the wrong FTI
 * linkage (e.g. "Other" when it should be FTI-linked, or vice versa).
 * Only SAVED or REQUESTED_FOR_CHANGE liquidations can be updated.
 * When switching from FTI-linked to "Other" (empty controlNo), the
 * totalAmountRequested is cleared so the user can enter a manual amount.
 * When switching to an FTI, totalAmountRequested is auto-filled from the
 * FTI's totalAmount (the enrichment on read handles this, but we also
 * persist it here for consistency).
 */
export async function updateLiquidationControlNo(
  liquidationId: string,
  newControlNo: string,
  requestingUserId: string,
): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? requestingUserId, async () => {
      await txQuery("select pg_advisory_xact_lock(hashtext('aic:liquidation'))");
      const [liquidation] = await txQuery<{ user_id: string; status: string }>(
        "select user_id, status from aic.liquidations where liquidation_id = $1 for update", [liquidationId],
      );
      if (!liquidation) throw new Error(`Liquidation ${liquidationId} not found.`);
      if (liquidation.user_id !== requestingUserId) throw new Error("You can only update your own liquidations.");
      if (!["SAVED", "REQUESTED_FOR_CHANGE"].includes(liquidation.status.toUpperCase())) {
        throw new Error(`Cannot update FTI linkage: liquidation status is "${liquidation.status}". Only SAVED or REQUESTED_FOR_CHANGE liquidations can be updated.`);
      }
      const trimmed = newControlNo.trim();
      if (trimmed) {
        const [existing] = await txQuery<{ liquidation_id: string }>(
          "select liquidation_id from aic.liquidations where control_no = $1 and liquidation_id <> $2 limit 1", [trimmed, liquidationId],
        );
        if (existing) throw new Error(`FTI ControlNo "${trimmed}" is already linked to another liquidation (${existing.liquidation_id.slice(0, 8)}…). Each FTI can only be linked to one liquidation.`);
      }
      const [request] = trimmed ? await txQuery<{ total_amount: string | null }>(
        "select total_amount from aic.fti_requests where control_no = $1", [trimmed],
      ) : [];
      const now = new Date().toISOString();
      await txQuery(
        `update aic.liquidations set control_no = nullif($2, ''),
         total_amount_requested = case when $2 = '' then null when $3::numeric > 0 then $3::numeric else total_amount_requested end,
         updated_by = $4, updated_at = $5 where liquidation_id = $1`,
        [liquidationId, newControlNo, request?.total_amount ?? null, requestingUserId, now],
      );
      // Each receipt's FTIControlNo follows the liquidation's link.
      await txQuery("update aic.receipt_items set fti_control_no = nullif($2, '') where liquidation_id = $1", [liquidationId, trimmed]);
      invalidateLiquidationCache();
    });
    return;
  }
  const all = await getAllLiquidations();
  const idx = all.findIndex((entry) => entry.liquidationId === liquidationId);
  if (idx === -1) throw new Error(`Liquidation ${liquidationId} not found.`);

  const liquidation = all[idx];

  // Ownership check
  if (liquidation.userId !== requestingUserId) {
    throw new Error("You can only update your own liquidations.");
  }

  // Status check
  const status = (liquidation.status || "").toUpperCase();
  if (!["SAVED", "REQUESTED_FOR_CHANGE"].includes(status)) {
    throw new Error(
      `Cannot update FTI linkage: liquidation status is "${liquidation.status}". Only SAVED or REQUESTED_FOR_CHANGE liquidations can be updated.`,
    );
  }

  // Duplicate check — prevent linking to an FTI ControlNo already used by
  // another liquidation (different liquidationId). Empty controlNo ("Other")
  // is always allowed — multiple liquidations can have no FTI.
  const trimmed = newControlNo.trim();
  if (trimmed) {
    const existing = all.find(
      (entry) =>
        entry.controlNo === trimmed && entry.liquidationId !== liquidationId,
    );
    if (existing) {
      throw new Error(
        `FTI ControlNo "${trimmed}" is already linked to another liquidation (${existing.liquidationId.slice(0, 8)}…). Each FTI can only be linked to one liquidation.`,
      );
    }
  }

  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();
  const rowNumber = idx + 2;

  // Update ControlNo (column B)
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${LIQUIDATIONS_SHEET}!B${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[newControlNo]] },
  });

  // Keep each receipt's FTIControlNo (AG) in step. Row numbers must come from an
  // unfiltered read.
  const receiptRows = (await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: RANGE_RECEIPT_ITEMS,
  })).data.values || [];
  const links = receiptRows.flatMap((row, i) =>
    (row[1] || "").toString().trim() === liquidationId
      ? [{ range: `${RECEIPT_ITEMS_SHEET}!AG${i + 2}`, values: [[trimmed]] }]
      : [],
  );
  if (links.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: { valueInputOption: "USER_ENTERED", data: links },
    });
  }

  // If switching to an FTI, auto-fill totalAmountRequested from the FTI.
  // If switching to "Other" (no FTI), clear totalAmountRequested.
  if (trimmed) {
    const { getAllFTIRequests } = await import("@/lib/ftiSheets");
    const requests = await getAllFTIRequests().catch(() => []);
    const matched = requests.find((r) => r.controlNo === trimmed);
    const ftiAmount = matched?.totalAmount;
    if (ftiAmount != null && ftiAmount > 0) {
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${LIQUIDATIONS_SHEET}!K${rowNumber}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [[String(ftiAmount)]] },
      });
    }
  } else {
    // Clear totalAmountRequested for "Other" liquidations
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${LIQUIDATIONS_SHEET}!K${rowNumber}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[""]] },
    });
  }

  await touchLiquidationAuditColumns(rowNumber, requestingUserId);
  invalidateLiquidationCache();
}

/**
 * Deletes a liquidation (parent row + all child receipt items) from the
 * Google Sheet. Only the original owner can delete their own liquidation
 * when it's in SAVED or REQUESTED_FOR_CHANGE status.
 */

export async function withdrawLiquidation(
  liquidationId: string,
  userId: string,
  force: boolean = false,
): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? userId, async () => {
      const [liq] = await txQuery<{ status: string; approved_by_user_id: string | null; user_id: string }>(
        "select status, approved_by_user_id, user_id from aic.liquidations where liquidation_id = $1 for update", [liquidationId],
      );
      if (!liq) throw new Error(`Liquidation ${liquidationId} not found.`);
      if (liq.status.toUpperCase() !== "SUBMITTED") throw new Error(`Cannot withdraw liquidation ${liquidationId}: status is "${liq.status}". Only SUBMITTED liquidations can be withdrawn.`);
      if (!force && liq.approved_by_user_id) throw new Error(`Cannot withdraw liquidation ${liquidationId}: an approver has already been assigned. Contact an administrator.`);
      if (!force && liq.user_id !== userId) throw new Error("You can only withdraw your own liquidations.");
      const now = new Date().toISOString();
      await txQuery(
        `update aic.liquidations set status = 'SAVED', approved_by_user_id = null,
         approved_by_name = null, approved_by_signature_url = null, approved_date = null,
         approval_comment = null, updated_by = $2, updated_at = $3 where liquidation_id = $1`,
        [liquidationId, userId, now],
      );
      invalidateLiquidationCache();
    });
    return;
  }
  const all = await getAllLiquidations();
  const idx = all.findIndex((e) => e.liquidationId === liquidationId);
  if (idx === -1) throw new Error(`Liquidation ${liquidationId} not found.`);
  const liq = all[idx];
  const st = (liq.status || "").toUpperCase();
  if (st !== "SUBMITTED") {
    throw new Error(`Cannot withdraw liquidation ${liquidationId}: status is "${liq.status}". Only SUBMITTED liquidations can be withdrawn.`);
  }
  if (!force && liq.approvedByUserId) {
    throw new Error(`Cannot withdraw liquidation ${liquidationId}: an approver has already been assigned. Contact an administrator.`);
  }
  if (!force && liq.userId !== userId) {
    throw new Error("You can only withdraw your own liquidations.");
  }
  const row = idx + 2;
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();
  for (const col of ["E", "F", "G", "H", "I", "J"]) {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${LIQUIDATIONS_SHEET}!${col}${row}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[col === "E" ? "SAVED" : ""]] },
    });
  }
  await touchLiquidationAuditColumns(row, userId);
  invalidateLiquidationCache();
}

/**
 * The owner reopens their own auto-approved liquidation so they can edit it.
 * It goes back to SAVED with the approval cleared; submitting it again
 * auto-approves it again. Approvals by anyone else stay locked, and so does a
 * liquidation whose cash return is already recorded.
 */
export async function reopenSelfApprovedLiquidation(liquidationId: string, userId: string): Promise<void> {
  if (!isPostgresBackend()) throw new Error("Reopening an auto-approved liquidation needs the database backend.");
  await inTransaction(currentActor() ?? userId, async () => {
    const [liq] = await txQuery<{
      status: string; user_id: string; approved_by_user_id: string | null;
      return_date: string | null; return_updated_at: string | null;
    }>(
      "select status, user_id, approved_by_user_id, return_date::text, return_updated_at::text from aic.liquidations where liquidation_id = $1 for update",
      [liquidationId],
    );
    if (!liq) throw new Error(`Liquidation ${liquidationId} not found.`);
    if (liq.user_id !== userId) throw new Error("You can only reopen your own liquidations.");
    const blocked = getReopenSelfApprovedBlockReason({
      status: liq.status || "",
      userId: liq.user_id,
      approvedByUserId: liq.approved_by_user_id ?? undefined,
      returnDate: liq.return_date ?? undefined,
      returnUpdatedAt: liq.return_updated_at ?? undefined,
    });
    if (blocked) throw new Error(blocked);
    const now = new Date().toISOString();
    await txQuery(
      `update aic.liquidations set status = 'SAVED', approved_by_user_id = null,
       approved_by_name = null, approved_by_signature_url = null, approved_date = null,
       approval_comment = null, updated_by = $2, updated_at = $3 where liquidation_id = $1`,
      [liquidationId, userId, now],
    );
    invalidateLiquidationCache();
  });
}

export async function deleteLiquidation(
  liquidationId: string,
  requestingUserId: string,
): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? requestingUserId, async () => {
      const [liquidation] = await txQuery<{ user_id: string; status: string }>(
        "select user_id, status from aic.liquidations where liquidation_id = $1 for update", [liquidationId],
      );
      if (!liquidation) throw new Error(`Liquidation ${liquidationId} not found.`);
      if (liquidation.user_id !== requestingUserId) throw new Error("You can only delete your own liquidations.");
      if (!["SAVED", "REQUESTED_FOR_CHANGE"].includes(liquidation.status.toUpperCase())) {
        throw new Error(`Cannot delete liquidation with status "${liquidation.status}". Only SAVED or REQUESTED_FOR_CHANGE liquidations can be deleted.`);
      }
      try {
        await txQuery("delete from aic.liquidations where liquidation_id = $1", [liquidationId]);
      } catch (error) {
        if (pgErrorCode(error) === "23503") throw new Error("Liquidation is in use and can't be deleted.");
        throw error;
      }
      invalidateLiquidationCache();
    });
    return;
  }
  const all = await getAllLiquidations();
  const idx = all.findIndex((entry) => entry.liquidationId === liquidationId);
  if (idx === -1) throw new Error(`Liquidation ${liquidationId} not found.`);

  const liquidation = all[idx];

  // Ownership check
  if (liquidation.userId !== requestingUserId) {
    throw new Error("You can only delete your own liquidations.");
  }

  // Status check — only allow delete for drafts / change-requested
  const status = (liquidation.status || "").toUpperCase();
  if (!["SAVED", "REQUESTED_FOR_CHANGE"].includes(status)) {
    throw new Error(
      `Cannot delete liquidation with status "${liquidation.status}". Only SAVED or REQUESTED_FOR_CHANGE liquidations can be deleted.`,
    );
  }

  // 1. Delete all receipt items for this liquidation
  const receiptItems = await getAllReceiptItems();
  const receiptRowNumbers: number[] = [];
  receiptItems.forEach((item, i) => {
    // Row index = i + 2 (header + 1-based)
    if (item.liquidationId === liquidationId) {
      receiptRowNumbers.push(i + 2);
    }
  });
  if (receiptRowNumbers.length > 0) {
    await deleteSheetRows(RECEIPT_ITEMS_SHEET, receiptRowNumbers);
  }

  // 2. Delete the liquidation parent row
  const liquidationRowNumber = idx + 2;
  await deleteSheetRows(LIQUIDATIONS_SHEET, [liquidationRowNumber]);

  invalidateLiquidationCache();
}
