import { withFTIWriteLock, isFTIWriteLocked } from "@/lib/ftiWriteLock";
import { ftiRevision } from "@/lib/ftiRevision";
import { ensureFTIWorkflowSchema } from "@/lib/ftiRecalculation";
import crypto from "crypto";
import {
  getSheetsClient,
  getDatabaseSpreadsheetId,
  getFTISpreadsheetId,
} from "@/lib/googleSheets";
import { getAllMiscellaneous } from "@/lib/miscellaneousSheets";
import { getUsers } from "@/lib/userSheets";
import { getCompanies } from "@/lib/companySheets";
import type {
  FTIRequest,
  FTIDetails,
  FTIExpenses,
  FTILegs,
  FTISegments,
  FTIDetailInput,
  FTILegsInput,
  FTIRequestFull,
} from "@/types/fti";
import { getGlobalFuelPrice } from "@/lib/ftiFuelPrice";
import { isPostgresBackend, pgErrorCode, txQuery } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import {
  computeDetailTotal,
  computeFuelCost,
  isEditableStatus,
  canWithdrawStatus,
  getReturnApprovedBlockReason,
} from "@/types/fti";

// ── Constants ──
const FTI_REQUEST_SHEET = "FTIRequests";
const FTI_DETAILS_SHEET = "FTIDetails";
const FTI_EXPENSES_SHEET = "FTIExpenses";
const FTI_LEGS_SHEET = "FTILegs";
const FTI_SEGMENTS_SHEET = "FTISegments";
const USER_FUEL_PER_KM_SHEET = "UserFuelPerKm";
const FTI_LIST_SHEET = "FTIList";

const RANGE_REQUEST = `${FTI_REQUEST_SHEET}!A2:N`;
const RANGE_DETAILS = `${FTI_DETAILS_SHEET}!A2:I`; // A=detailId, B=controlNo, C=date, D=itinerary, E=description, F=km, G=fuelPrice, H=fuelSubTotal, I=tollFee
const RANGE_EXPENSES = `${FTI_EXPENSES_SHEET}!A2:D`; // A=expenseId, B=detailId, C=miscCode, D=amount
const RANGE_LEGS = `${FTI_LEGS_SHEET}!A2:I`; // A=legId, B=detailId, C=controlNo, D=originName, E=originAddress, F=destName, G=destAddress, H=tollFee, I=distanceKm
const RANGE_SEGMENTS = `${FTI_SEGMENTS_SHEET}!A2:H`; // A=segmentId, B=legId, C=detailId, D=controlNo, E=group, F=entryGate, G=exitGate, H=tollFee
const RANGE_USER_FUEL = `${USER_FUEL_PER_KM_SHEET}!A2:B`; // A=userId, B=KmPerLiter


const DEFAULT_KM_PER_LITER = 12;

async function getRequiredGlobalFuelPrice(): Promise<number> {
  const fuelPrice = await getGlobalFuelPrice();
  if (fuelPrice === null) {
    throw new Error("Fuel price has not been configured by the After Sales Manager.");
  }
  return fuelPrice;
}

// UserId → legacy FTIList technician name (matches the previous tech admin's records).
const FTI_LIST_TECHNICIAN_NAMES: Record<string, string> = {
  "24b3d020-de29-4ad6-9045-cd38bbf9fa92": "Edralinda, Jhon Jhon C.",
  "02b3e166-2cfe-4620-9c2f-b1e592b49b1e": "Abogado, Jerico",
  "743f7a59-7a74-447d-9495-1ba93dfdc7f7": "Sacop, Jodillo",
  "54c8e375-fa9f-4d1c-b214-2a325bd2fd07": "Ordonez, Atillano",
  "cc476062-ec0f-4861-9fe8-da2a6dfd6c9c": "Carmona Von",
};

// ── Simple TTL Cache ──────────────────────────
// Reduces Google Sheets API round-trips for hot reads (list/detail loads).
const cache = new Map<string, { value: unknown; expires: number }>();
const CACHE_TTL_MS = 10_000;
const FUEL_CACHE_TTL_MS = 60_000;

function cacheGet<T>(key: string): T | undefined {
  if (isPostgresBackend()) return undefined;
  if (isFTIWriteLocked()) return undefined;
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expires) {
    cache.delete(key);
    return undefined;
  }
  return entry.value as T;
}

function cacheSet(key: string, value: unknown, ttlMs: number): void {
  if (isFTIWriteLocked()) return;
  // Prevent unbounded growth
  if (cache.size > 500) {
    for (const [k] of cache) cache.delete(k);
  }
  cache.set(key, { value, expires: Date.now() + ttlMs });
}

export function invalidateFTICache(): void {
  for (const [key] of cache) {
    if (
      key.startsWith("fti:requests") ||
      key.startsWith("fti:details") ||
      key.startsWith("fti:expenses") ||
      key.startsWith("fti:legs")
    ) {
      cache.delete(key);
    }
  }
}

// ── Helpers ──

function generateUUID(): string {
  return crypto.randomUUID();
}

/** Format a date in Asia/Manila timezone as `YYYY-MM-DD HH:mm:ss`. */
function formatPhilippineTimestamp(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value || "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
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
}

async function findRequestRowNumber(controlNo: string): Promise<number> {
  const all = await getAllFTIRequests();
  const idx = all.findIndex((r) => r.controlNo === controlNo);
  if (idx === -1) throw new Error(`FTI request ${controlNo} not found`);
  return idx + 2;
}

export function generateFTIRef(): string {
  const ts = formatPhilippineTimestamp().replace(/[-: ]/g, "");
  return `CTRL-${ts}`;
}

/**
 * Throws if the request is in a locked state (SUBMITTED or APPROVED).
 */
async function guardEditableStatus(controlNo: string): Promise<void> {
  const all = await getAllFTIRequests();
  const req = all.find((r) => r.controlNo === controlNo);
  if (!req) throw new Error(`FTI request ${controlNo} not found`);
  if (!isEditableStatus(req.status)) {
    throw new Error(
      `Cannot modify request ${controlNo}: status is "${req.status}".`,
    );
  }
}

/**
 * Read KmPerLiter for a user from the UserFuelPerKm sheet.
 * Falls back to DEFAULT_KM_PER_LITER (12) when the user is not listed.
 */
export async function getKmPerLiter(userId: string): Promise<number> {
  if (!userId) return DEFAULT_KM_PER_LITER;
  const cacheKey = `fti:fuel:${userId}`;
  const cached = cacheGet<number>(cacheKey);
  if (cached !== undefined) return cached;

  let value = DEFAULT_KM_PER_LITER;
  try {
    const rows = isPostgresBackend()
      ? await sheetRowsForRange(RANGE_USER_FUEL)
      : (await (await getSheetsClient()).spreadsheets.values.get({
          spreadsheetId: await getDatabaseSpreadsheetId(),
          range: RANGE_USER_FUEL,
        })).data.values || [];
    const row = rows.find((r) => (r[0] || "").toString().trim() === userId);
    if (row) {
      const parsed = parseFloat((row[1] || "").toString().trim());
      if (!isNaN(parsed) && parsed > 0) value = parsed;
    }
  } catch {
    // fall back to default
  }
  cacheSet(cacheKey, value, FUEL_CACHE_TTL_MS);
  return value;
}

/**
 * Compute FuelSubTotal for a detail using the user's KmPerLiter.
 * Formula: (km / kmPerLiter) * fuelPrice
 */
function computeFuelSubTotal(
  km: number,
  fuelPrice: number,
  kmPerLiter: number,
): number {
  return parseFloat(computeFuelCost(km, fuelPrice, kmPerLiter).toFixed(2));
}

// ── Whole-sheet cached readers ────────────────
// Reading each sheet ONCE (cached 10s) and joining in memory avoids the
// N+1 Google Sheets API call pattern that caused rate-limit runtime errors.

async function getAllFTIRequestsRaw(): Promise<FTIRequest[]> {
  const rows = isPostgresBackend()
    ? await sheetRowsForRange(RANGE_REQUEST)
    : (await (await getSheetsClient()).spreadsheets.values.get({
        spreadsheetId: await getDatabaseSpreadsheetId(),
        range: RANGE_REQUEST,
      })).data.values || [];
  return rows.map((row) => ({
    controlNo: (row[0] || "").toString().trim(),
    userId: (row[1] || "").toString().trim(),
    status: (row[2] || "").toString().trim(),
    dateCreated: (row[3] || "").toString().trim(),
    ftiFileLink: (row[4] || "").toString().trim() || undefined,
    totalAmount: (row[5] || "").toString().trim()
      ? parseFloat((row[5] || "").toString().trim())
      : undefined,
    approvedByUserId: (row[6] || "").toString().trim() || undefined,
    approvedByName: (row[7] || "").toString().trim() || undefined,
    approvedBySignatureUrl: (row[8] || "").toString().trim() || undefined,
    approvedDate: (row[9] || "").toString().trim() || undefined,
    approvalComment: (row[10] || "").toString().trim() || undefined,
    pdfStatus: (row[11] || "").toString().trim() || undefined,
  }));
}

async function getAllDetails(): Promise<FTIDetails[]> {
  const cacheKey = "fti:details";
  const cached = cacheGet<FTIDetails[]>(cacheKey);
  if (cached !== undefined) return cached;

  const rows = isPostgresBackend()
    ? await sheetRowsForRange(RANGE_DETAILS)
    : (await (await getSheetsClient()).spreadsheets.values.get({
        spreadsheetId: await getDatabaseSpreadsheetId(),
        range: RANGE_DETAILS,
      })).data.values || [];
  const details = rows.map((row) => ({
    detailId: (row[0] || "").toString().trim(),
    controlNo: (row[1] || "").toString().trim(),
    date: (row[2] || "").toString().trim(),
    itinerary: (row[3] || "").toString().trim(),
    description: (row[4] || "").toString().trim(),
    km: parseFloat((row[5] || "0").toString().trim()) || 0,
    fuelPrice: parseFloat((row[6] || "0").toString().trim()) || 0,
    fuelSubTotal: parseFloat((row[7] || "0").toString().trim()) || 0,
    tollFee: parseFloat((row[8] || "0").toString().trim()) || 0,
  }));
  cacheSet(cacheKey, details, CACHE_TTL_MS);
  return details;
}

async function getAllExpenses(): Promise<FTIExpenses[]> {
  const cacheKey = "fti:expenses";
  const cached = cacheGet<FTIExpenses[]>(cacheKey);
  if (cached !== undefined) return cached;

  const rows = isPostgresBackend()
    ? await sheetRowsForRange(RANGE_EXPENSES)
    : (await (await getSheetsClient()).spreadsheets.values.get({
        spreadsheetId: await getDatabaseSpreadsheetId(),
        range: RANGE_EXPENSES,
      })).data.values || [];
  const expenses = rows.map((row) => ({
    expenseId: (row[0] || "").toString().trim(),
    detailId: (row[1] || "").toString().trim(),
    miscCode: (row[2] || "").toString().trim(),
    amount: parseFloat((row[3] || "0").toString().trim()) || 0,
  }));
  cacheSet(cacheKey, expenses, CACHE_TTL_MS);
  return expenses;
}

async function getAllLegs(): Promise<FTILegs[]> {
  const cacheKey = "fti:legs";
  const cached = cacheGet<FTILegs[]>(cacheKey);
  if (cached !== undefined) return cached;

  const rows = isPostgresBackend()
    ? await sheetRowsForRange(RANGE_LEGS)
    : (await (await getSheetsClient()).spreadsheets.values.get({
        spreadsheetId: await getDatabaseSpreadsheetId(),
        range: RANGE_LEGS,
      })).data.values || [];
  const legs = rows.map((row) => ({
    legId: (row[0] || "").toString().trim(),
    detailId: (row[1] || "").toString().trim(),
    controlNo: (row[2] || "").toString().trim(),
    originName: (row[3] || "").toString().trim(),
    originAddress: (row[4] || "").toString().trim(),
    destName: (row[5] || "").toString().trim(),
    destAddress: (row[6] || "").toString().trim(),
    tollFee: parseFloat((row[7] || "0").toString().trim()) || 0,
    distanceKm: parseFloat((row[8] || "0").toString().trim()) || 0,
  }));
  cacheSet(cacheKey, legs, CACHE_TTL_MS);
  return legs;
}

async function getAllSegments(): Promise<FTISegments[]> {
  const cacheKey = "fti:segments";
  const cached = cacheGet<FTISegments[]>(cacheKey);
  if (cached !== undefined) return cached;

  const rows = isPostgresBackend()
    ? await sheetRowsForRange(RANGE_SEGMENTS)
    : (await (await getSheetsClient()).spreadsheets.values.get({
        spreadsheetId: await getDatabaseSpreadsheetId(),
        range: RANGE_SEGMENTS,
      })).data.values || [];
  const segments = rows.map((row) => ({
    segmentId: (row[0] || "").toString().trim(),
    legId: (row[1] || "").toString().trim(),
    detailId: (row[2] || "").toString().trim(),
    controlNo: (row[3] || "").toString().trim(),
    groupName: (row[4] || "").toString().trim(),
    entryGate: (row[5] || "").toString().trim(),
    exitGate: (row[6] || "").toString().trim(),
    tollFee: parseFloat((row[7] || "0").toString().trim()) || 0,
  }));
  cacheSet(cacheKey, segments, CACHE_TTL_MS);
  return segments;
}

// ── FTIRequests ──

export async function getAllFTIRequests(): Promise<FTIRequest[]> {
  const cacheKey = "fti:requests";
  const cached = cacheGet<FTIRequest[]>(cacheKey);
  if (cached !== undefined) return cached;
  const requests = await getAllFTIRequestsRaw();
  cacheSet(cacheKey, requests, CACHE_TTL_MS);
  return requests;
}

export async function getUserFTIRequests(
  userId: string,
): Promise<FTIRequest[]> {
  const all = await getAllFTIRequests();
  return all.filter((request) => request.userId === userId.trim());
}

/**
 * Creates an in-memory FTI request draft. Nothing is written to the
 * spreadsheet until the user saves/submits (see `saveFullFTIRequest`).
 */
async function createFTIRequestUnlocked(userId: string): Promise<FTIRequest> {
  return {
    controlNo: generateFTIRef(),
    userId,
    status: "DRAFT",
    dateCreated: formatPhilippineTimestamp(),
  };
}

/**
 * Resolve the approver for a requester from the UserApprovers sheet.
 * Returns undefined when no approver is configured.
 */
export async function resolveApproverForRequester(
  userId: string,
): Promise<{ approverUserId: string } | null> {
  try {
    const { getApproverForRequester } =
      await import("@/lib/userApproverSheets");
    const { getUsers } = await import("@/lib/userSheets");
    const users = await getUsers().catch(() => []);
    const user = users.find((u) => u.userId === userId);
    if (!user) return null;
    const mapping = await getApproverForRequester(
      userId,
      user.departmentId,
      "FTI",
    );
    return mapping ? { approverUserId: mapping.approverUserId } : null;
  } catch {
    return null;
  }
}

async function updateFTIApprovalUnlocked(
  controlNo: string,
  action: "approve" | "request_change" | "reject",
  approvedByUserId: string,
  approvedByName?: string,
  approvedBySignatureUrl?: string,
  comment?: string,
): Promise<void> {
  if (isPostgresBackend()) {
    const req = (await getAllFTIRequests()).find((row) => row.controlNo === controlNo);
    if (!req) throw new Error(`FTI request ${controlNo} not found`);
    if (!["SENT", "SUBMITTED"].includes(req.status.toUpperCase())) {
      throw new Error("Only a submitted FTI can receive an approval decision.");
    }
    const status = action === "approve" ? "APPROVED" : action === "request_change" ? "REQUESTED_FOR_CHANGE" : "REJECTED";
    const isApprove = action === "approve";
    const pendingPdf = isApprove || Boolean(req.ftiFileLink);
    await txQuery(
      `update aic.fti_requests set status = $2, approved_by_user_id = $3,
       approved_by_name = $4, approved_by_signature_url = $5,
       approved_date = ($6::timestamp at time zone 'Asia/Manila'), approval_comment = $7,
       pdf_status = case when $8 then 'PENDING' else pdf_status end,
       pdf_retry_at = case when $8 then null else pdf_retry_at end,
       pdf_attempts = case when $8 then 0 else pdf_attempts end
       where control_no = $1`,
      [controlNo, status, approvedByUserId, isApprove ? approvedByName || null : null,
        isApprove ? approvedBySignatureUrl || null : null,
        isApprove ? formatPhilippineTimestamp() : null, comment || null, pendingPdf],
    );
    // PostgreSQL: legacy FTIList export moves to the outbox (follow-on).
    invalidateFTICache();
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const all = await getAllFTIRequests();
  const idx = all.findIndex((r) => r.controlNo === controlNo);
  if (idx === -1) throw new Error(`FTI request ${controlNo} not found`);
  const rowNumber = idx + 2; // +2: header + 0-index

  const status =
    action === "approve"
      ? "APPROVED"
      : action === "request_change"
        ? "REQUESTED_FOR_CHANGE"
        : "REJECTED";
  const dateApproved = formatPhilippineTimestamp();
  const isApprove = action === "approve";

  const sheets = await getSheetsClient();
  await ensureFTIWorkflowSchema();
  if (!["SENT", "SUBMITTED"].includes(all[idx].status.toUpperCase())) {
    throw new Error("Only a submitted FTI can receive an approval decision.");
  }
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: { valueInputOption: "RAW", data: [
      { range: `FTIRequests!C${rowNumber}`, values: [[status]] },
      { range: `FTIRequests!G${rowNumber}:K${rowNumber}`, values: [[approvedByUserId, isApprove ? approvedByName || "" : "", isApprove ? approvedBySignatureUrl || "" : "", isApprove ? dateApproved : "", comment || ""]] },
      ...(isApprove || all[idx].ftiFileLink ? [{ range: `FTIRequests!L${rowNumber}:N${rowNumber}`, values: [["PENDING", "", 0]] }] : []),
    ] },
  });

  // Mirror the approved details into the legacy FTIList tab (approve only).
  if (action === "approve") {
    await exportFTIListOnApproval(controlNo).catch(() => {
      // Non-fatal: approval already persisted; log export failure.
    });
  }
  invalidateFTICache();
}

export class FTIApproverRequiredError extends Error {}

async function updateFTIRequestStatusUnlocked(
  controlNo: string,
  status: string,
): Promise<void> {
  if (isPostgresBackend()) {
    const req = (await getAllFTIRequests()).find((row) => row.controlNo === controlNo);
    if (!req) throw new Error(`FTI request ${controlNo} not found`);
    if (status.toUpperCase() === "SENT" && !req.approvedByUserId) {
      const users = await getUsers().catch(() => []);
      const requester = users.find((user) => user.userId === req.userId);
      if (requester?.requiresApproval === false) {
        await txQuery(
          "update aic.fti_requests set status = 'APPROVED', approved_by_user_id = $2, approved_by_name = $3, approved_date = ($4::timestamp at time zone 'Asia/Manila') where control_no = $1",
          [controlNo, req.userId, requester.fullName, formatPhilippineTimestamp()],
        );
        // PostgreSQL: legacy FTIList export moves to the outbox (follow-on).
        invalidateFTICache();
        return;
      }
      const approver = await resolveApproverForRequester(req.userId);
      if (!approver) throw new FTIApproverRequiredError(
        "No approver is configured for this user. Contact your administrator before submitting.",
      );
      await txQuery(
        "update aic.fti_requests set status = $2, approved_by_user_id = $3 where control_no = $1",
        [controlNo, status, approver.approverUserId],
      );
      invalidateFTICache();
      return;
    }
    await txQuery("update aic.fti_requests set status = $2 where control_no = $1", [controlNo, status]);
    invalidateFTICache();
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const all = await getAllFTIRequests();
  const idx = all.findIndex((r) => r.controlNo === controlNo);
  if (idx === -1) throw new Error(`FTI request ${controlNo} not found`);
  const rowNumber = idx + 2; // +2: header + 0-index

  // When a request is submitted, auto-assign the configured approver.
  if (status.toUpperCase() === "SENT") {
    const req = all[idx];
    if (req && !req.approvedByUserId) {
      // Approval exemption: users flagged "does not require approval" have
      // their FTI auto-approved on submission, without an approver.
      const { getUsers } = await import("@/lib/userSheets");
      const users = await getUsers().catch(() => []);
      const requester = users.find((u) => u.userId === req.userId);

      if (requester && requester.requiresApproval === false) {
        const sheets = await getSheetsClient();
        const dateApproved = formatPhilippineTimestamp();
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${FTI_REQUEST_SHEET}!C${rowNumber}`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [["APPROVED"]] },
        });
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${FTI_REQUEST_SHEET}!G${rowNumber}`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [[req.userId]] },
        });
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${FTI_REQUEST_SHEET}!H${rowNumber}`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [[requester.fullName]] },
        });
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${FTI_REQUEST_SHEET}!J${rowNumber}`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [[dateApproved]] },
        });
        // Mirror the approved details into the legacy FTIList tab (non-fatal).
        await exportFTIListOnApproval(controlNo).catch(() => {});
        invalidateFTICache();
        return;
      }

      const approver = await resolveApproverForRequester(req.userId);
      if (!approver) {
        throw new FTIApproverRequiredError(
          "No approver is configured for this user. Contact your administrator before submitting.",
        );
      }
      const sheets = await getSheetsClient();
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${FTI_REQUEST_SHEET}!C${rowNumber}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [[status]] },
      });
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${FTI_REQUEST_SHEET}!G${rowNumber}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [[approver.approverUserId]] },
      });
      invalidateFTICache();
      return;
    }
  }

  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${FTI_REQUEST_SHEET}!C${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[status]] },
  });
  invalidateFTICache();
}

/**
 * Write the Google Drive PDF link into column E for an FTI request.
 */
async function updateFTIFileLinkUnlocked(
  controlNo: string,
  ftiFileLink: string,
): Promise<void> {
  if (!ftiFileLink) return;
  if (isPostgresBackend()) {
    const updated = await txQuery<{ control_no: string }>(
      "update aic.fti_requests set fti_file_link = $2 where control_no = $1 returning control_no",
      [controlNo, ftiFileLink],
    );
    if (!updated.length) throw new Error(`FTI request ${controlNo} not found`);
    invalidateFTICache();
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const all = await getAllFTIRequests();
  const idx = all.findIndex((r) => r.controlNo === controlNo);
  if (idx === -1) throw new Error(`FTI request ${controlNo} not found`);
  const rowNumber = idx + 2; // +2: header + 0-index

  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${FTI_REQUEST_SHEET}!E${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[ftiFileLink]] },
  });
  invalidateFTICache();
}

/**
 * Append the approved request's details to the legacy FTIList tab.
 * FTIList columns: A=Technician, B=Date, C=Itinerary, D=Description,
 * E=Kilometer, F=Fuel Price, G=Toll gate, H=Miscellaneous, I=Misc. Amount, J=FTI REF
 * One row per detail; misc codes joined by ", " and amounts summed.
 */
export async function exportFTIListOnApproval(
  controlNo: string,
): Promise<void> {
  if (isPostgresBackend()) {
    // PostgreSQL: legacy FTIList export moves to the outbox (follow-on).
    return;
  }
  const full = await getFTIRequestFull(controlNo);
  if (!full) return;

  const technician =
    FTI_LIST_TECHNICIAN_NAMES[full.userId] || full.userName || full.userId;

  const miscMap = new Map<string, string>();
  for (const m of await getAllMiscellaneous()) {
    miscMap.set(m.code, m.description || m.code);
  }

  const rows = full.details.map((det) => {
    const codes = det.expenses.map((e) => e.miscCode).filter(Boolean);
    const miscDesc = codes.map((c) => miscMap.get(c) || c).join(", ");
    const miscAmount = det.expenses.reduce((s, e) => s + (e.amount || 0), 0);
    // FTIList dates are DD/MM/YYYY; our detail dates are YYYY-MM-DD.
    const dateParts = (det.date || "").split("-");
    const legacyDate =
      dateParts.length === 3
        ? `${dateParts[2]}/${dateParts[1]}/${dateParts[0]}`
        : det.date;

    return [
      technician,
      legacyDate,
      det.itinerary,
      det.description,
      String(det.km || 0),
      String(det.fuelPrice || 0),
      String(det.tollFee || 0),
      miscDesc,
      miscAmount ? String(miscAmount) : "",
      controlNo,
    ];
  });

  if (rows.length === 0) return;

  const spreadsheetId = await getFTISpreadsheetId();
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${FTI_LIST_SHEET}!A:J`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: rows },
  });
}

// ── FTIDetails ──

export async function getFTIDetails(controlNo: string): Promise<FTIDetails[]> {
  const all = await getAllDetails();
  return all.filter((d) => d.controlNo === controlNo);
}

async function saveFTIDetailsUnlocked(
  controlNo: string,
  items: {
    date: string;
    itinerary: string;
    description: string;
    km: number;
    fuelPrice: number;
    tollFee: number;
  }[],
): Promise<FTIDetails[]> {
  if (isPostgresBackend()) {
    await guardEditableStatus(controlNo);
    await deleteDetailsAndExpensesForRequest(controlNo);
    if (items.length === 0) { await recomputeRequestTotal(controlNo); return []; }
    const req = (await getAllFTIRequests()).find((row) => row.controlNo === controlNo);
    const kmPerLiter = await getKmPerLiter(req?.userId || "");
    const fuelPrice = await getRequiredGlobalFuelPrice();
    const details: FTIDetails[] = items.map((item) => ({
      detailId: generateUUID(), controlNo, date: item.date,
      itinerary: item.itinerary, description: item.description, km: item.km,
      fuelPrice, fuelSubTotal: computeFuelSubTotal(item.km, fuelPrice, kmPerLiter),
      tollFee: item.tollFee,
    }));
    const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
    await upsertSheetRows(FTI_DETAILS_SHEET,
      ["DetailId", "ControlNo", "Date", "Itinerary", "Description", "Kilometer", "FuelPrice", "FuelSubTotal", "TollFee"],
      details.map((detail) => [detail.detailId, detail.controlNo, detail.date, detail.itinerary,
        detail.description, detail.km, detail.fuelPrice, detail.fuelSubTotal, detail.tollFee]),
    );
    invalidateFTICache();
    await recomputeRequestTotal(controlNo);
    return details;
  }
  await guardEditableStatus(controlNo);

  // Wipe out existing detail rows for this controlNo to avoid orphan row accumulation
  await deleteDetailsAndExpensesForRequest(controlNo);

  if (items.length === 0) { await recomputeRequestTotal(controlNo); return []; }

  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();

  // Resolve the request's owner to compute fuel subtotal with their KmPerLiter
  const allRequests = await getAllFTIRequests();
  const req = allRequests.find((r) => r.controlNo === controlNo);
  const kmPerLiter = await getKmPerLiter(req?.userId || "");
  const fuelPrice = await getRequiredGlobalFuelPrice();

  const details: FTIDetails[] = items.map((item) => ({
    detailId: generateUUID(),
    controlNo,
    date: item.date,
    itinerary: item.itinerary,
    description: item.description,
    km: item.km,
    fuelPrice,
    fuelSubTotal: computeFuelSubTotal(item.km, fuelPrice, kmPerLiter),
    tollFee: item.tollFee,
  }));

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${FTI_DETAILS_SHEET}!A:I`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: details.map((d) => [
        d.detailId,
        d.controlNo,
        d.date,
        d.itinerary,
        d.description,
        String(d.km),
        String(d.fuelPrice),
        String(d.fuelSubTotal),
        String(d.tollFee),
      ]),
    },
  });

  invalidateFTICache();
  await recomputeRequestTotal(controlNo);
  return details;
}

// ── FTILegs ──

/**
 * Fetch legs for a single detail row.
 */
export async function getFTILegs(detailId: string): Promise<FTILegs[]> {
  const all = await getAllLegs();
  return all.filter((leg) => leg.detailId === detailId);
}

async function deleteLegsForRequest(controlNo: string): Promise<void> {
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();

  const legsRes = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: RANGE_LEGS,
  });
  const legRows = legsRes.data.values || [];
  const legIds = new Set<string>();
  const legRowNumbers: number[] = [];
  legRows.forEach((row, i) => {
    if ((row[2] || "").toString().trim() === controlNo) {
      legIds.add((row[0] || "").toString().trim());
      legRowNumbers.push(i + 2);
    }
  });

  if (legIds.size > 0) {
    const segRes = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: RANGE_SEGMENTS,
    });
    const segRows = segRes.data.values || [];
    const segRowNumbers: number[] = [];
    segRows.forEach((row, i) => {
      if (legIds.has((row[1] || "").toString().trim())) {
        segRowNumbers.push(i + 2);
      }
    });
    await deleteSheetRows(FTI_SEGMENTS_SHEET, segRowNumbers);
  }

  await deleteSheetRows(FTI_LEGS_SHEET, legRowNumbers);
  invalidateFTICache();
}

async function saveFTILegs(
  controlNo: string,
  detailId: string,
  legs: FTILegsInput[],
): Promise<void> {
  if (!legs || legs.length === 0) return;
  if (isPostgresBackend()) {
    const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
    for (const leg of legs) {
      const legId = leg.legId || generateUUID();
      const segmentTotal = (leg.segments || []).reduce((sum, segment) => sum + (segment.tollFee || 0), 0);
      const tollFee = segmentTotal > 0 ? segmentTotal : leg.tollFee || 0;
      await upsertSheetRows(FTI_LEGS_SHEET,
        ["LegId", "DetailId", "ControlNo", "OriginName", "OriginAddress", "DestName", "DestAddress", "TollFee", "DistanceKm"],
        [[legId, detailId, controlNo, (leg.originName || "").toString().trim().toUpperCase(),
          (leg.originAddress || "").toString().trim().toUpperCase(),
          (leg.destName || "").toString().trim().toUpperCase(),
          (leg.destAddress || "").toString().trim().toUpperCase(), tollFee, leg.distanceKm || 0]],
      );
      const segments = (leg.segments || []).filter((segment) => segment.group);
      if (segments.length) await upsertSheetRows(FTI_SEGMENTS_SHEET,
        ["SegmentId", "LegId", "DetailId", "ControlNo", "Group", "EntryGate", "ExitGate", "TollFee"],
        segments.map((segment) => [generateUUID(), legId, detailId, controlNo,
          segment.group, segment.entry, segment.exit, segment.tollFee || 0]),
      );
    }
    invalidateFTICache();
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();

  const legRows = legs.map((leg) => {
    const segmentTotal = (leg.segments || []).reduce(
      (s, seg) => s + (seg.tollFee || 0),
      0,
    );
    const tollFee = segmentTotal > 0 ? segmentTotal : leg.tollFee || 0;
    return {
      legId: leg.legId || generateUUID(),
      parked: [
        detailId,
        controlNo,
        (leg.originName || "").toString().trim().toUpperCase(),
        (leg.originAddress || "").toString().trim().toUpperCase(),
        (leg.destName || "").toString().trim().toUpperCase(),
        (leg.destAddress || "").toString().trim().toUpperCase(),
        String(tollFee),
        String(leg.distanceKm || 0),
      ],
    };
  });

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${FTI_LEGS_SHEET}!A:I`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: legRows.map((l) => [l.legId, ...l.parked]),
    },
  });

  // One row per expressway segment, linked to its leg via LegId.
  const segmentRows: (string | number)[][] = [];
  legRows.forEach((l, i) => {
    for (const seg of legs[i].segments || []) {
      if (!seg.group) continue;
      segmentRows.push([
        generateUUID(),
        l.legId,
        detailId,
        controlNo,
        seg.group,
        seg.entry,
        seg.exit,
        seg.tollFee || 0,
      ]);
    }
  });
  if (segmentRows.length > 0) {
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${FTI_SEGMENTS_SHEET}!A:H`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: segmentRows },
    });
  }

  invalidateFTICache();
}

// ── FTIExpenses ──

export async function getFTIExpenses(detailId: string): Promise<FTIExpenses[]> {
  const all = await getAllExpenses();
  return all.filter((exp) => exp.detailId === detailId);
}

async function saveFTIExpensesUnlocked(
  detailId: string,
  items: { miscCode: string; amount: number }[],
): Promise<FTIExpenses[]> {
  if (isPostgresBackend()) {
    const detail = (await getAllDetails()).find((row) => row.detailId === detailId);
    if (detail) await guardEditableStatus(detail.controlNo);
    const expenses: FTIExpenses[] = items.map((item) => ({
      expenseId: generateUUID(), detailId, miscCode: item.miscCode, amount: item.amount,
    }));
    if (expenses.length > 0) {
      const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
      await upsertSheetRows(FTI_EXPENSES_SHEET, ["ExpenseId", "DetailId", "MiscellaneousCode", "Amount"],
        expenses.map((expense) => [expense.expenseId, expense.detailId, expense.miscCode, expense.amount]));
    }
    invalidateFTICache();
    if (detail) await recomputeRequestTotal(detail.controlNo);
    return expenses;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();

  const allDetails = await getAllDetails();
  const detail = allDetails.find((d) => d.detailId === detailId);
  if (detail) {
    await guardEditableStatus(detail.controlNo);
  }

  const expenses: FTIExpenses[] = items.map((item) => ({
    expenseId: generateUUID(),
    detailId,
    miscCode: item.miscCode,
    amount: item.amount,
  }));

  if (expenses.length > 0) {
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${FTI_EXPENSES_SHEET}!A:D`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: expenses.map((e) => [
          e.expenseId,
          e.detailId,
          e.miscCode,
          String(e.amount),
        ]),
      },
    });
  }

  invalidateFTICache();
  if (detail) await recomputeRequestTotal(detail.controlNo);
  return expenses;
}

// ── Single-detail immediate persistence (DRAFT row-save flow) ──

async function deleteSingleDetailRow(detailId: string): Promise<void> {
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();

  const [expensesRes, legsRes] = await Promise.all([
    sheets.spreadsheets.values.get({ spreadsheetId, range: RANGE_EXPENSES }),
    sheets.spreadsheets.values.get({ spreadsheetId, range: RANGE_LEGS }),
  ]);

  const expenseRowNumbers: number[] = [];
  (expensesRes.data.values || []).forEach((row, i) => {
    if ((row[1] || "").toString().trim() === detailId) {
      expenseRowNumbers.push(i + 2);
    }
  });

  const legIds = new Set<string>();
  const legRowNumbers: number[] = [];
  (legsRes.data.values || []).forEach((row, i) => {
    if ((row[1] || "").toString().trim() === detailId) {
      legIds.add((row[0] || "").toString().trim());
      legRowNumbers.push(i + 2);
    }
  });

  if (legIds.size > 0) {
    const segRes = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: RANGE_SEGMENTS,
    });
    const segRowNumbers: number[] = [];
    (segRes.data.values || []).forEach((row, i) => {
      if (legIds.has((row[1] || "").toString().trim())) {
        segRowNumbers.push(i + 2);
      }
    });
    await deleteSheetRows(FTI_SEGMENTS_SHEET, segRowNumbers);
  }

  await deleteSheetRows(FTI_EXPENSES_SHEET, expenseRowNumbers);
  await deleteSheetRows(FTI_LEGS_SHEET, legRowNumbers);

  const detailsRes = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: RANGE_DETAILS,
  });
  const detailRowNumbers: number[] = [];
  (detailsRes.data.values || []).forEach((row, i) => {
    if ((row[0] || "").toString().trim() === detailId) {
      detailRowNumbers.push(i + 2);
    }
  });
  await deleteSheetRows(FTI_DETAILS_SHEET, detailRowNumbers);
  invalidateFTICache();
}

async function saveDetailExpenses(
  detailId: string,
  expenses: { miscCode: string; amount: number }[],
): Promise<void> {
  if (!expenses || expenses.length === 0) return;
  if (isPostgresBackend()) {
    const rows = expenses.filter((expense) => expense.miscCode).map((expense) => [
      generateUUID(), detailId, expense.miscCode, expense.amount || 0,
    ]);
    if (rows.length) {
      const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
      await upsertSheetRows(FTI_EXPENSES_SHEET,
        ["ExpenseId", "DetailId", "MiscellaneousCode", "Amount"], rows);
    }
    invalidateFTICache();
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${FTI_EXPENSES_SHEET}!A:D`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: expenses
        .filter((e) => e.miscCode)
        .map((e) => [
          generateUUID(),
          detailId,
          e.miscCode,
          String(e.amount || 0),
        ]),
    },
  });
  invalidateFTICache();
}

async function recomputeRequestTotal(controlNo: string): Promise<void> {
  if (isPostgresBackend()) {
    const details = await getAllDetails();
    const expenses = await getAllExpenses();
    const request = (await getAllFTIRequests()).find((row) => row.controlNo === controlNo);
    if (!request) return;
    const total = details.filter((detail) => detail.controlNo === controlNo).reduce((sum, detail) => {
      const detailExpenses = expenses.filter((expense) => expense.detailId === detail.detailId);
      return sum + computeDetailTotal(detail, detailExpenses);
    }, 0);
    await txQuery("update aic.fti_requests set total_amount = $2 where control_no = $1", [controlNo, total]);
    invalidateFTICache();
    return;
  }
  const [details, expenses, all] = await Promise.all([
    getAllDetails(),
    getAllExpenses(),
    getAllFTIRequests(),
  ]);
  const idx = all.findIndex((r) => r.controlNo === controlNo);
  if (idx === -1) return;
  const dets = details.filter((d) => d.controlNo === controlNo);
  const total = dets.reduce((sum, det) => {
    const detExp = expenses.filter((e) => e.detailId === det.detailId);
    return sum + computeDetailTotal(det, detExp);
  }, 0);
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${FTI_REQUEST_SHEET}!F${idx + 2}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[String(total)]] },
  });
  invalidateFTICache();
}

/**
 * Immediately persist a single itinerary (detail) row under a DRAFT request.
 * Auto-creates the request row on first add when no controlNo exists yet.
 */
async function appendFTIDetailUnlocked(
  controlNo: string,
  detail: FTIDetailInput,
  userId?: string,
): Promise<{ controlNo: string; detailId: string }> {
  if (isPostgresBackend()) {
    const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
    let existing = (await getAllFTIRequests()).find((request) => request.controlNo === controlNo);
    if (!existing) {
      const effectiveUserId = userId || "";
      await upsertSheetRows(FTI_REQUEST_SHEET,
        ["ControlNo", "UserId", "Status", "DateCreated"],
        [[controlNo, effectiveUserId, "DRAFT", formatPhilippineTimestamp()]]);
      invalidateFTICache();
      existing = (await getAllFTIRequests()).find((request) => request.controlNo === controlNo);
    }
    await guardEditableStatus(controlNo);
    const kmPerLiter = await getKmPerLiter(existing?.userId || userId || "");
    const fuelPrice = await getRequiredGlobalFuelPrice();
    const detailId = detail.detailId || generateUUID();
    const fuelSubTotal = computeFuelSubTotal(detail.km, fuelPrice, kmPerLiter);
    await upsertSheetRows(FTI_DETAILS_SHEET,
      ["DetailId", "ControlNo", "Date", "Itinerary", "Description", "Kilometer", "FuelPrice", "FuelSubTotal", "TollFee"],
      [[detailId, controlNo, detail.date, (detail.itinerary || "").toUpperCase(),
        (detail.description || "").toUpperCase(), detail.km || 0, fuelPrice, fuelSubTotal, detail.tollFee || 0]],
    );
    if (detail.legs?.length) await saveFTILegs(controlNo, detailId, detail.legs);
    await saveDetailExpenses(detailId, detail.expenses || []);
    await recomputeRequestTotal(controlNo);
    invalidateFTICache();
    return { controlNo, detailId };
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();
  const all = await getAllFTIRequests();
  let existing = all.find((r) => r.controlNo === controlNo);

  if (!existing) {
    const effectiveUserId = userId || "";
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${FTI_REQUEST_SHEET}!A:D`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [[controlNo, effectiveUserId, "DRAFT", formatPhilippineTimestamp()]],
      },
    });
    invalidateFTICache();
    existing = {
      controlNo,
      userId: effectiveUserId,
      status: "DRAFT",
      dateCreated: formatPhilippineTimestamp(),
    };
  }

  await guardEditableStatus(controlNo);

  const effectiveUserIdForFuel = existing?.userId || userId || "";
  const kmPerLiter = await getKmPerLiter(effectiveUserIdForFuel);
  const fuelPrice = await getRequiredGlobalFuelPrice();
  const detailId = detail.detailId || generateUUID();
  const fuelSubTotal = computeFuelSubTotal(detail.km, fuelPrice, kmPerLiter);

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${FTI_DETAILS_SHEET}!A:I`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [
        [
          detailId,
          controlNo,
          detail.date,
          (detail.itinerary || "").toUpperCase(),
          (detail.description || "").toUpperCase(),
          String(detail.km || 0),
          String(fuelPrice),
          String(fuelSubTotal),
          String(detail.tollFee || 0),
        ],
      ],
    },
  });

  if (detail.legs && detail.legs.length > 0) {
    await saveFTILegs(controlNo, detailId, detail.legs);
  }
  await saveDetailExpenses(detailId, detail.expenses || []);
  await recomputeRequestTotal(controlNo);
  invalidateFTICache();
  return { controlNo, detailId };
}

/** Expenses, legs and segments reference a detail row, so they go first. */
async function deletePostgresDetailChildren(detailId: string): Promise<void> {
  await txQuery(
    `delete from aic.fti_segments where detail_id = $1 or leg_id in
     (select leg_id from aic.fti_legs where detail_id = $1)`, [detailId],
  );
  await txQuery("delete from aic.fti_expenses where detail_id = $1", [detailId]);
  await txQuery("delete from aic.fti_legs where detail_id = $1", [detailId]);
}

/** Replace a single detail row (used when editing an itinerary row). */
async function updateFTIDetailUnlocked(
  controlNo: string,
  detailId: string,
  detail: FTIDetailInput,
  userId?: string,
): Promise<void> {
  if (isPostgresBackend()) {
    await guardEditableStatus(controlNo);
    const existing = (await getAllDetails()).find((row) => row.detailId === detailId);
    if (!existing || existing.controlNo !== controlNo) throw new Error("FTI detail not found.");
    await deletePostgresDetailChildren(detailId);
    await appendFTIDetailUnlocked(controlNo, { ...detail, detailId }, userId);
    return;
  }
  await guardEditableStatus(controlNo);
  await deleteSingleDetailRow(detailId);
  await appendFTIDetail(controlNo, { ...detail, detailId }, userId);
}

/** Delete a single detail row plus its expenses/legs/segments. */
async function deleteFTIDetailRowUnlocked(detailId: string): Promise<void> {
  const allDetails = await getAllDetails();
  const det = allDetails.find((d) => d.detailId === detailId);
  if (!det) return;
  await guardEditableStatus(det.controlNo);
  if (isPostgresBackend()) {
    await deletePostgresDetailChildren(detailId);
    await txQuery("delete from aic.fti_details where detail_id = $1", [detailId]);
    invalidateFTICache();
    await recomputeRequestTotal(det.controlNo);
    return;
  }
  await deleteSingleDetailRow(detailId);
  await recomputeRequestTotal(det.controlNo);
}

async function deleteDetailsAndExpensesForRequest(
  controlNo: string,
): Promise<void> {
  if (isPostgresBackend()) {
    await txQuery(
      `delete from aic.fti_segments where control_no = $1 or leg_id in
       (select leg_id from aic.fti_legs where control_no = $1)`, [controlNo],
    );
    await txQuery(
      `delete from aic.fti_expenses where detail_id in
       (select detail_id from aic.fti_details where control_no = $1)`, [controlNo],
    );
    await txQuery("delete from aic.fti_legs where control_no = $1", [controlNo]);
    await txQuery("delete from aic.fti_details where control_no = $1", [controlNo]);
    invalidateFTICache();
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();

  // Direct reads: we need exact spreadsheet row numbers for deletion.
  const [detailsRes, expensesRes] = await Promise.all([
    sheets.spreadsheets.values.get({ spreadsheetId, range: RANGE_DETAILS }),
    sheets.spreadsheets.values.get({ spreadsheetId, range: RANGE_EXPENSES }),
  ]);

  const detailRows = detailsRes.data.values || [];
  const expenseRows = expensesRes.data.values || [];

  const detailIds = new Set<string>();
  const detailRowNumbers: number[] = [];
  detailRows.forEach((row, i) => {
    if ((row[1] || "").toString().trim() === controlNo) {
      detailIds.add((row[0] || "").toString().trim());
      detailRowNumbers.push(i + 2);
    }
  });

  const expenseRowNumbers: number[] = [];
  expenseRows.forEach((row, i) => {
    const detailId = (row[1] || "").toString().trim();
    if (detailIds.has(detailId)) {
      expenseRowNumbers.push(i + 2);
    }
  });

  await deleteSheetRows(FTI_EXPENSES_SHEET, expenseRowNumbers);
  await deleteSheetRows(FTI_DETAILS_SHEET, detailRowNumbers);
  await deleteLegsForRequest(controlNo);
  invalidateFTICache();
}

export async function getFTIRequestFull(
  controlNo: string,
  fresh = false,
): Promise<FTIRequestFull | null> {
  if (fresh) invalidateFTICache();
  const [all, users] = await Promise.all([
    getAllFTIRequests(),
    getUsers().catch(() => []),
  ]);
  const req = all.find((r) => r.controlNo === controlNo);
  if (!req) return null;

  const user = users.find((u) => u.userId === req.userId);

  // Bulk-read all three sheets once (cached) and join in memory.
  const [details, expenses, legs, segments] = await Promise.all([
    getAllDetails(),
    getAllExpenses(),
    getAllLegs(),
    getAllSegments(),
  ]);

  const detailsForRequest = details.filter((d) => d.controlNo === controlNo);
  const detailsWithExpenses = detailsForRequest.map((det) => {
    const detExpenses = expenses.filter((e) => e.detailId === det.detailId);
    const detLegs = legs
      .filter((l) => l.detailId === det.detailId)
      .map((l) => ({
        ...l,
        segments: segments.filter((s) => s.legId === l.legId),
      }));
    return { ...det, expenses: detExpenses, legs: detLegs };
  });

  const computedTotal = detailsWithExpenses.reduce(
    (sum, det) => sum + computeDetailTotal(det, det.expenses),
    0,
  );
  const totalAmount =
    typeof req.totalAmount === "number" ? req.totalAmount : computedTotal;

  const full: FTIRequestFull = {
    ...req,
    userName: user?.fullName || req.userId,
    totalAmount,
    details: detailsWithExpenses,
  };
  return { ...full, revision: ftiRevision(full) };
}


async function withdrawFTIRequestUnlocked(
  controlNo: string,
  userId: string,
  force: boolean = false,
): Promise<void> {
  if (isPostgresBackend()) {
    const req = (await getAllFTIRequests()).find((row) => row.controlNo === controlNo);
    if (!req) throw new Error(`FTI request ${controlNo} not found`);
    if (!canWithdrawStatus(req.status)) {
      throw new Error(`Cannot withdraw request ${controlNo}: status is "${req.status}". Only submitted requests can be withdrawn.`);
    }
    if (!force && req.userId !== userId) throw new Error("You can only withdraw your own requests.");
    await txQuery(
      `update aic.fti_requests set status = 'DRAFT', approved_by_user_id = null,
       approved_by_name = null, approved_by_signature_url = null,
       approved_date = null, approval_comment = null where control_no = $1`,
      [controlNo],
    );
    invalidateFTICache();
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const all = await getAllFTIRequests();
  const idx = all.findIndex((r) => r.controlNo === controlNo);
  if (idx === -1) throw new Error(`FTI request ${controlNo} not found`);
  const req = all[idx];
  if (!canWithdrawStatus(req.status || "")) {
    throw new Error(`Cannot withdraw request ${controlNo}: status is "${req.status}". Only submitted requests can be withdrawn.`);
  }
  if (!force && req.userId !== userId) {
    throw new Error("You can only withdraw your own requests.");
  }
  const row = idx + 2;
  const sheets = await getSheetsClient();
  for (const col of ["C", "G", "H", "I", "J", "K"]) {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${FTI_REQUEST_SHEET}!${col}${row}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[col === "C" ? "DRAFT" : ""]] },
    });
  }
  invalidateFTICache();
}

/** A rule stops an approved FTI from going back to its requester. */
export class FTIReturnBlockedError extends Error {}

/**
 * Sends an APPROVED request back to its requester as REQUESTED_FOR_CHANGE,
 * so they can edit and resubmit it. Clears the approval (approver, name,
 * signature, date) so the next submission is routed and signed again, and
 * stores the comment for the requester. A saved PDF is queued to be redrawn
 * without the signature. Refused once any expense liquidation uses the FTI.
 */
async function returnApprovedFTIRequestUnlocked(
  controlNo: string,
  comment: string,
  options: { selfReopenBy?: string } = {},
): Promise<void> {
  // The owner reopening their own auto-approved FTI needs no comment.
  const selfReopenBy = options.selfReopenBy?.trim() || "";
  const note = selfReopenBy ? "" : comment.trim();
  if (!selfReopenBy) {
    const commentError = getReturnApprovedBlockReason({ status: "APPROVED", hasLiquidation: false, comment: note });
    if (commentError) throw new FTIReturnBlockedError(commentError);
  }
  if (isPostgresBackend()) {
    // One statement checks status and liquidations, so neither can change
    // between the check and the write.
    const returned = await txQuery<{ control_no: string }>(
      `update aic.fti_requests set status = 'REQUESTED_FOR_CHANGE', approved_by_user_id = null,
       approved_by_name = null, approved_by_signature_url = null, approved_date = null,
       approval_comment = nullif($2, ''),
       pdf_status = case when coalesce(fti_file_link, '') <> '' then 'PENDING' else pdf_status end,
       pdf_retry_at = case when coalesce(fti_file_link, '') <> '' then null else pdf_retry_at end,
       pdf_attempts = case when coalesce(fti_file_link, '') <> '' then 0 else pdf_attempts end
       where control_no = $1 and upper(status) = 'APPROVED'
         and ($3 = '' or (user_id = $3 and approved_by_user_id = user_id))
         and not exists (select 1 from aic.liquidations l where l.control_no = $1)
       returning control_no`,
      [controlNo, note, selfReopenBy],
    );
    if (!returned.length) {
      if (selfReopenBy) {
        const [own] = await txQuery<{ user_id: string; approved_by_user_id: string | null; status: string }>(
          "select user_id, approved_by_user_id, status from aic.fti_requests where control_no = $1",
          [controlNo],
        );
        if (own && (own.status || "").toUpperCase() === "APPROVED"
          && (own.user_id !== selfReopenBy || own.approved_by_user_id !== own.user_id)) {
          throw new FTIReturnBlockedError("Only an FTI that was auto-approved can be reopened by its requester.");
        }
      }
      const [row] = await txQuery<{ status: string; has_liquidation: boolean }>(
        `select status, exists (select 1 from aic.liquidations l where l.control_no = r.control_no) as has_liquidation
         from aic.fti_requests r where control_no = $1`,
        [controlNo],
      );
      if (!row) throw new Error(`FTI request ${controlNo} not found`);
      throw new FTIReturnBlockedError(
        getReturnApprovedBlockReason({ status: row.status || "", hasLiquidation: row.has_liquidation })
          || "This FTI can't be returned right now. Refresh and try again.",
      );
    }
    invalidateFTICache();
    return;
  }
  const all = await getAllFTIRequests();
  const idx = all.findIndex((r) => r.controlNo === controlNo);
  if (idx === -1) throw new Error(`FTI request ${controlNo} not found`);
  const req = all[idx];
  const { getAllLiquidations, invalidateLiquidationCache } = await import("@/lib/liquidationSheets");
  invalidateLiquidationCache();
  const hasLiquidation = (await getAllLiquidations()).some((l) => l.controlNo === controlNo);
  const blocked = getReturnApprovedBlockReason({ status: req.status, hasLiquidation });
  if (blocked) throw new FTIReturnBlockedError(blocked);
  if (selfReopenBy && (req.userId !== selfReopenBy || req.approvedByUserId !== req.userId)) {
    throw new FTIReturnBlockedError("Only an FTI that was auto-approved can be reopened by its requester.");
  }
  await ensureFTIWorkflowSchema();
  const row = idx + 2;
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: await getDatabaseSpreadsheetId(),
    requestBody: { valueInputOption: "RAW", data: [
      { range: `${FTI_REQUEST_SHEET}!C${row}`, values: [["REQUESTED_FOR_CHANGE"]] },
      { range: `${FTI_REQUEST_SHEET}!G${row}:K${row}`, values: [["", "", "", "", note]] },
      ...(req.ftiFileLink ? [{ range: `${FTI_REQUEST_SHEET}!L${row}:N${row}`, values: [["PENDING", "", 0]] }] : []),
    ] },
  });
  invalidateFTICache();
}

async function deleteFTIRequestUnlocked(controlNo: string): Promise<void> {
  await guardEditableStatus(controlNo);
  if (isPostgresBackend()) {
    await deleteDetailsAndExpensesForRequest(controlNo);
    try {
      const deleted = await txQuery<{ control_no: string }>(
        "delete from aic.fti_requests where control_no = $1 returning control_no", [controlNo],
      );
      if (!deleted.length) throw new Error(`FTI request ${controlNo} not found`);
    } catch (error) {
      if (pgErrorCode(error) === "23503") throw new Error("FTI request is in use and can't be deleted.");
      throw error;
    }
    invalidateFTICache();
    return;
  }
  await deleteDetailsAndExpensesForRequest(controlNo);
  const rowNumber = await findRequestRowNumber(controlNo);
  await deleteSheetRows(FTI_REQUEST_SHEET, [rowNumber]);
  invalidateFTICache();
}

async function saveFullFTIRequestUnlocked(
  controlNo: string,
  status: string,
  details: FTIDetailInput[],
  userId?: string,
): Promise<void> {
  if (isPostgresBackend()) {
    const { upsertSheetRows } = await import("@/lib/db/sheetWrites");
    const existing = (await getAllFTIRequests()).find((request) => request.controlNo === controlNo);
    const effectiveUserId = existing?.userId || userId || "";
    const kmPerLiter = await getKmPerLiter(effectiveUserId);
    const fuelPrice = await getRequiredGlobalFuelPrice();
    if (existing) {
      if (status.toUpperCase() === "SUBMITTED") {
        if (!["DRAFT", "REQUESTED_FOR_CHANGE"].includes(existing.status.toUpperCase())) {
          throw new Error(`Cannot submit request ${controlNo}: status is "${existing.status}".`);
        }
      } else {
        await guardEditableStatus(controlNo);
      }
      await updateFTIRequestStatusUnlocked(controlNo, status);
    } else {
      await upsertSheetRows(FTI_REQUEST_SHEET,
        ["ControlNo", "UserId", "Status", "DateCreated"],
        [[controlNo, effectiveUserId, status, formatPhilippineTimestamp()]]);
      invalidateFTICache();
    }
    await deleteDetailsAndExpensesForRequest(controlNo);
    if (!details.length) { await recomputeRequestTotal(controlNo); return; }
    const savedDetails: FTIDetails[] = details.map((item) => ({
      detailId: item.detailId || generateUUID(), controlNo, date: item.date,
      itinerary: item.itinerary.toUpperCase(), description: (item.description || "").toUpperCase(),
      km: item.km, fuelPrice,
      fuelSubTotal: computeFuelSubTotal(item.km, fuelPrice, kmPerLiter), tollFee: item.tollFee,
    }));
    await upsertSheetRows(FTI_DETAILS_SHEET,
      ["DetailId", "ControlNo", "Date", "Itinerary", "Description", "Kilometer", "FuelPrice", "FuelSubTotal", "TollFee"],
      savedDetails.map((detail) => [detail.detailId, detail.controlNo, detail.date, detail.itinerary,
        detail.description, detail.km, detail.fuelPrice, detail.fuelSubTotal, detail.tollFee]),
    );
    for (let index = 0; index < details.length; index++) {
      if (details[index].legs?.length) await saveFTILegs(controlNo, savedDetails[index].detailId, details[index].legs!);
      await saveDetailExpenses(savedDetails[index].detailId, details[index].expenses || []);
    }
    await recomputeRequestTotal(controlNo);
    invalidateFTICache();
    return;
  }
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const sheets = await getSheetsClient();
  const all = await getAllFTIRequests();
  const existing = all.find((r) => r.controlNo === controlNo);

  // Resolve the owner of this request to compute fuel subtotals correctly.
  const effectiveUserId = existing?.userId || userId || "";
  const kmPerLiter = await getKmPerLiter(effectiveUserId);
  const fuelPrice = await getRequiredGlobalFuelPrice();

  if (existing) {
    const currentStatus = existing.status.toUpperCase();
    if (status.toUpperCase() === "SUBMITTED") {
      if (!["DRAFT", "REQUESTED_FOR_CHANGE"].includes(currentStatus)) {
        throw new Error(
          `Cannot submit request ${controlNo}: status is "${existing.status}".`,
        );
      }
    } else {
      await guardEditableStatus(controlNo);
    }
    await updateFTIRequestStatus(controlNo, status);
  } else {
    // First save: create the request row (memory-stage draft becomes persisted)
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${FTI_REQUEST_SHEET}!A:D`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [
          [controlNo, effectiveUserId, status, formatPhilippineTimestamp()],
        ],
      },
    });
    invalidateFTICache();
  }

  await deleteDetailsAndExpensesForRequest(controlNo);

  if (details.length === 0) { await recomputeRequestTotal(controlNo); return; }

  const savedDetails: FTIDetails[] = details.map((item) => ({
    detailId: item.detailId || generateUUID(),
    controlNo,
    date: item.date,
    itinerary: item.itinerary.toUpperCase(),
    description: (item.description || "").toUpperCase(),
    km: item.km,
    fuelPrice,
    fuelSubTotal: computeFuelSubTotal(item.km, fuelPrice, kmPerLiter),
    tollFee: item.tollFee,
  }));

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${FTI_DETAILS_SHEET}!A:I`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: savedDetails.map((d) => [
        d.detailId,
        d.controlNo,
        d.date,
        d.itinerary,
        d.description,
        String(d.km),
        String(d.fuelPrice),
        String(d.fuelSubTotal),
        String(d.tollFee),
      ]),
    },
  });
  invalidateFTICache();

  // Save per-leg origin/dest, toll, distance
  for (let i = 0; i < details.length; i++) {
    const item = details[i];
    const detailId = savedDetails[i].detailId;
    if (item.legs && item.legs.length > 0) {
      await saveFTILegs(controlNo, detailId, item.legs);
    }
  }

  const allExpenses: FTIExpenses[] = [];
  for (let i = 0; i < details.length; i++) {
    const item = details[i];
    const detailId = savedDetails[i].detailId;
    for (const exp of item.expenses || []) {
      if (!exp.miscCode) continue;
      allExpenses.push({
        expenseId: generateUUID(),
        detailId,
        miscCode: exp.miscCode,
        amount: exp.amount,
      });
    }
  }

  if (allExpenses.length > 0) {
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${FTI_EXPENSES_SHEET}!A:D`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: allExpenses.map((e) => [
          e.expenseId,
          e.detailId,
          e.miscCode,
          String(e.amount),
        ]),
      },
    });
  }

  // Persist the total to column F so list views do not recompute per row.
  const totalAmount = savedDetails.reduce((sum, det) => {
    const detExp = allExpenses.filter((e) => e.detailId === det.detailId);
    return sum + computeDetailTotal(det, detExp);
  }, 0);
  const updatedAll = await getAllFTIRequests();
  const rowIdx = updatedAll.findIndex((r) => r.controlNo === controlNo);
  if (rowIdx !== -1) {
    const rowNumber = rowIdx + 2;
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: FTI_REQUEST_SHEET + "!F" + rowNumber,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[String(totalAmount)]] },
    });
    invalidateFTICache();
  }
}

// ── Info / Lookup Data ──

export async function getTechnicians(): Promise<
  { userId: string; fullName: string }[]
> {
  const users = await getUsers();
  return users
    .filter((u) => u.departmentId === 1 && u.positionId === 2)
    .map((u) => ({ userId: u.userId, fullName: u.fullName }));
}

export async function getMiscellaneous(): Promise<
  { code: string; description: string }[]
> {
  return await getAllMiscellaneous();
}

export async function getCompanyList(): Promise<
  { companyName: string; address: string }[]
> {
  const companies = await getCompanies();
  return companies.map((c) => ({
    companyName: c.companyName,
    address: c.address,
  }));
}

// ── Toll Matrix ──

export { getExpresswayGroups, getTollMatrix } from "@/lib/tollMatrix";

// ── Bulk High-Performance Fetcher ──

export async function getAllFTIEntries(): Promise<
  {
    technician: string;
    date: string;
    itinerary: string;
    description: string;
    kilometer: number;
    fuelPrice: number;
    fuelSubTotal: number;
    tollFee: number;
    miscellaneous: string;
    miscAmount: number;
    ftiRef: string;
    status: string;
  }[]
> {
  const [requests, details, expenses, users] = await Promise.all([
    getAllFTIRequests(),
    getAllDetails(),
    getAllExpenses(),
    getUsers().catch(() => []),
  ]);

  const userMap = new Map(users.map((u) => [u.userId, u.fullName]));

  const expenseMap = new Map<string, { codes: string[]; total: number }>();
  for (const exp of expenses) {
    const detailId = exp.detailId;
    if (!expenseMap.has(detailId)) {
      expenseMap.set(detailId, { codes: [], total: 0 });
    }
    const entry = expenseMap.get(detailId)!;
    if (exp.miscCode) entry.codes.push(exp.miscCode);
    entry.total += exp.amount;
  }

  const detailsMap = new Map<string, (FTIDetails & { miscCodes: string[]; miscAmount: number })[]>();
  for (const det of details) {
    const expData = expenseMap.get(det.detailId) || { codes: [], total: 0 };
    if (!detailsMap.has(det.controlNo)) {
      detailsMap.set(det.controlNo, []);
    }
    detailsMap.get(det.controlNo)!.push({
      ...det,
      miscCodes: expData.codes,
      miscAmount: expData.total,
    });
  }

  const entries: Awaited<ReturnType<typeof getAllFTIEntries>> = [];
  for (const req of requests) {
    const technician = userMap.get(req.userId) || req.userId;
    const reqDetails = detailsMap.get(req.controlNo) || [];
    for (const det of reqDetails) {
      entries.push({
        technician,
        date: det.date,
        itinerary: det.itinerary,
        description: det.description,
        kilometer: det.km,
        fuelPrice: det.fuelPrice,
        fuelSubTotal: det.fuelSubTotal,
        tollFee: det.tollFee,
        miscellaneous: det.miscCodes.join(", "),
        miscAmount: det.miscAmount,
        ftiRef: req.controlNo,
        status: req.status,
      });
    }
  }

  return entries;
}

// ── Backward-compatible legacy handlers ──

export async function submitFTIEntry(data: {
  technician: string;
  date: string;
  itinerary: string;
  description: string;
  kilometer: string;
  fuelPrice: string;
  tollFee: string;
  miscellaneous: string;
  miscAmount: string;
  ftiRef: string;
  status?: string;
}): Promise<void> {
  await submitFTIEntries([data]);
}

async function submitFTIEntriesUnlocked(
  rows: {
    technician: string;
    date: string;
    itinerary: string;
    description: string;
    kilometer: string;
    fuelPrice: string;
    tollFee: string;
    miscellaneous: string;
    miscAmount: string;
    ftiRef: string;
    status?: string;
  }[],
): Promise<void> {
  if (rows.length === 0) return;

  const controlNo = rows[0].ftiRef || generateFTIRef();
  const users = await getUsers().catch(() => []);
  const technicianName = rows[0].technician;
  const user = users.find(
    (u) => u.fullName.toLowerCase() === technicianName.toLowerCase(),
  );

  const userId = user?.userId || technicianName;

  const allRequests = await getAllFTIRequests();
  const existingReq = allRequests.find((r) => r.controlNo === controlNo);

  if (!existingReq && !isPostgresBackend()) {
    const spreadsheetId = await getDatabaseSpreadsheetId();
    const sheets = await getSheetsClient();
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${FTI_REQUEST_SHEET}!A:D`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [
          [
            controlNo,
            userId,
            rows[0].status || "SAVED",
            formatPhilippineTimestamp(),
          ],
        ],
      },
    });
    invalidateFTICache();
  }

  const formattedDetails: FTIDetailInput[] = rows.map((row) => {
    const miscCodes = row.miscellaneous
      ? row.miscellaneous
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean)
      : [];
    const totalMisc = parseFloat(row.miscAmount) || 0;
    const perMiscAmount =
      miscCodes.length > 0 ? totalMisc / miscCodes.length : 0;

    return {
      date: row.date,
      itinerary: row.itinerary,
      description: row.description,
      km: parseFloat(row.kilometer) || 0,
      fuelPrice: parseFloat(row.fuelPrice) || 0,
      tollFee: parseFloat(row.tollFee) || 0,
      expenses: miscCodes.map((code) => ({
        miscCode: code,
        amount: perMiscAmount,
      })),
    };
  });

  await saveFullFTIRequest(
    controlNo,
    rows[0].status || "SAVED",
    formattedDetails,
    isPostgresBackend() ? userId : undefined,
  );
}

async function markLinkedPdfPending(controlNo: string): Promise<void> {
  const all = await getAllFTIRequests();
  const index = all.findIndex(r => r.controlNo === controlNo);
  if (index < 0 || !all[index].ftiFileLink) return;
  if (isPostgresBackend()) {
    await txQuery(
      "update aic.fti_requests set pdf_status = 'PENDING', pdf_retry_at = null, pdf_attempts = 0 where control_no = $1",
      [controlNo],
    );
    return;
  }
  await ensureFTIWorkflowSchema();
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.update({
    spreadsheetId: await getDatabaseSpreadsheetId(),
    range: `FTIRequests!L${index + 2}:N${index + 2}`,
    valueInputOption: "RAW", requestBody: { values: [["PENDING", "", 0]] },
  });
}

async function requestForDetail(detailId: string): Promise<string | undefined> {
  return (await getAllDetails()).find(d => d.detailId === detailId)?.controlNo;
}

function ftiMutation<A extends unknown[], R>(
  mutation: (...args: A) => Promise<R>,
  requestForPdf?: (...args: A) => string | undefined | Promise<string | undefined>,
) {
  return (...args: A): Promise<R> => withFTIWriteLock(async () => {
    invalidateFTICache();
    try {
      const controlNo = await requestForPdf?.(...args);
      const result = await mutation(...args);
      if (controlNo) await markLinkedPdfPending(controlNo);
      return result;
    } finally { invalidateFTICache(); }
  });
}
export const createFTIRequest = ftiMutation(createFTIRequestUnlocked);
export const updateFTIApproval = ftiMutation(updateFTIApprovalUnlocked);
export const updateFTIRequestStatus = ftiMutation(updateFTIRequestStatusUnlocked, controlNo => controlNo);
export const updateFTIFileLink = ftiMutation(updateFTIFileLinkUnlocked);
export const saveFTIDetails = ftiMutation(saveFTIDetailsUnlocked, controlNo => controlNo);
export const saveFTIExpenses = ftiMutation(saveFTIExpensesUnlocked, requestForDetail);
export const appendFTIDetail = ftiMutation(appendFTIDetailUnlocked, controlNo => controlNo);
export const updateFTIDetail = ftiMutation(updateFTIDetailUnlocked, controlNo => controlNo);
export const deleteFTIDetailRow = ftiMutation(deleteFTIDetailRowUnlocked, requestForDetail);
export const withdrawFTIRequest = ftiMutation(withdrawFTIRequestUnlocked, controlNo => controlNo);
export const deleteFTIRequest = ftiMutation(deleteFTIRequestUnlocked);
export const returnApprovedFTIRequest = ftiMutation(returnApprovedFTIRequestUnlocked);
export const saveFullFTIRequest = ftiMutation(saveFullFTIRequestUnlocked, controlNo => controlNo);
export const submitFTIEntries = ftiMutation(submitFTIEntriesUnlocked);
