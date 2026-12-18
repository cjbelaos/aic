import { getSheetsClient, getDatabaseSpreadsheetId } from "@/lib/googleSheets";
import { isPostgresBackend } from "@/lib/db/postgres";
import { txQuery, pgErrorCode } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { deleteMasterRecord, writeMasterData } from "@/lib/masterDataTransaction";
import { col, iso, ref, sheetRows } from "@/lib/db/sheetRows";
import {
  Company,
  CompanyType,
  CreateCompanyPayload,
  UpdateCompanyPayload,
} from "@/types/company";

const COMPANIES_SHEET = "Companies";
const COMPANY_HEADERS = ["CompanyId", "CompanyType", "CompanyName", "TIN", "Address", "Latitude", "Longitude", "Status", "BillingCompanyId", "CreatedBy", "CreatedAt", "UpdatedBy", "UpdatedAt"];
const COMPANIES_RANGE = `${COMPANIES_SHEET}!A2:M`; // A:companyId, B:companyType, C:companyName, D:tin, E:address, F:latitude, G:longitude, H:status, I:billingCompanyId, J:createdBy, K:createdAt, L:updatedBy, M:updatedAt

function getRowFromId(id: string): number {
  const rowStr = id.replace("comp_", "");
  const rowNum = parseInt(rowStr, 10);
  if (isNaN(rowNum)) {
    throw new Error(`Invalid Company ID format: ${id}`);
  }
  return rowNum;
}

function parseCompanyType(value: string | undefined): CompanyType {
  const v = (value || "").trim().toLowerCase();
  if (v === "customer") return "Customer";
  if (v === "both") return "Both";
  return "Supplier";
}

function parseStatus(value: string | undefined): "active" | "inactive" {
  if (value === undefined || value === "") return "active";
  const v = value.trim().toLowerCase();
  return v === "active" || v === "true" ? "active" : "inactive";
}

/**
 * Generates the next sequential CompanyId (COMP-<n>) based on the highest
 * existing numeric suffix. Unlike row-count-based generation, this stays
 * collision-free even when rows are deleted from the middle of the sheet.
 */
function generateCompanyId(rows: unknown[][]): string {
  let max = 0;
  rows.forEach((row) => {
    const match = /^COMP-(\d+)$/i.exec(String(row[0] || "").trim());
    if (match) {
      const num = parseInt(match[1], 10);
      if (num > max) max = num;
    }
  });
  return `COMP-${max + 1}`;
}

// Companies!A:I in PostgreSQL (aic.companies), for DATA_BACKEND=postgres.
const COMPANY_COLUMNS = [...["company_id", "company_type", "company_name", "tin", "address", "latitude", "longitude", "status"].map(col), ref("billing_company_id", "BillingCompanyId"), col("created_by"), iso("created_at"), col("updated_by"), iso("updated_at")];

export async function getCompanies(): Promise<Company[]> {
  try {
    const rows = isPostgresBackend()
      ? await sheetRows("aic.companies", COMPANY_COLUMNS)
      : (await (await getSheetsClient()).spreadsheets.values.get({
          spreadsheetId: await getDatabaseSpreadsheetId(),
          range: COMPANIES_RANGE,
        })).data.values;

    if (!rows || rows.length === 0) {
      return [];
    }

    return (
      rows
        .map((row, index): Company => {
          const rowNumber = index + 2; // +2 because row 1 is header, data starts at row 2
          return {
            id: `comp_${rowNumber}`,
            row: rowNumber,
            companyId: row[0] || "",
            companyType: parseCompanyType(row[1]),
            companyName: row[2] || "",
            tin: row[3] || "",
            address: row[4] || "",
            latitude: row[5] ? parseFloat(row[5]) : undefined,
            longitude: row[6] ? parseFloat(row[6]) : undefined,
            status: parseStatus(row[7]),
            billingCompanyId: String(row[8] || "").trim() || undefined,
            createdBy: String(row[9] || "").trim() || undefined,
            createdAt: String(row[10] || "").trim() || undefined,
            updatedBy: String(row[11] || "").trim() || undefined,
            updatedAt: String(row[12] || "").trim() || undefined,
          };
        })
        // Hide stale/blank rows (e.g. leftover rows containing only an ID and no
        // profile data). Rows are still mapped to their physical row number above,
        // so update/delete targeting remains correct after filtering.
        .filter((c) => c.companyName.trim() !== "")
    );
  } catch (error) {
    console.error("Failed to fetch companies from Google Sheets:", error);
    throw error;
  }
}

/** Companies whose type is Supplier or Both. */
export async function getSuppliers(): Promise<Company[]> {
  const all = await getCompanies();
  return all.filter(
    (c) => c.companyType === "Supplier" || c.companyType === "Both",
  );
}

/** Companies whose type is Customer or Both. */
export async function getCustomers(): Promise<Company[]> {
  const all = await getCompanies();
  return all.filter(
    (c) => c.companyType === "Customer" || c.companyType === "Both",
  );
}

async function validateBillingCompany(id: string | undefined, ownId?: string) {
  if (!id) return;
  const payer = (await getCustomers()).find(c => c.companyId === id);
  if (!payer || payer.status !== "active" || id === ownId) throw new Error("Choose another active customer as the billing company.");
}
async function ensureBillingColumn(sheets: Awaited<ReturnType<typeof getSheetsClient>>, spreadsheetId: string) {
  const header = await sheets.spreadsheets.values.get({ spreadsheetId, range: "Companies!I1" });
  const value = String(header.data.values?.[0]?.[0] || "");
  if (value && value !== "BillingCompanyId") throw new Error("Companies column I is already in use.");
  if (!value) await sheets.spreadsheets.values.update({ spreadsheetId, range: "Companies!I1", valueInputOption: "RAW", requestBody: { values: [["BillingCompanyId"]] } });
}

async function savedCompany(companyId: string): Promise<Company> {
  const company = (await getCompanies()).find(row => row.companyId === companyId);
  if (!company) throw new Error("Company was not saved.");
  return company;
}

async function addPostgresCompany(payload: CreateCompanyPayload, actor: string): Promise<Company> {
  return writeMasterData(COMPANIES_SHEET, async () => {
    const now = new Date().toISOString();
    await validateBillingCompany(payload.billingCompanyId, payload.companyId);
    const rows = await sheetRowsForRange(COMPANIES_RANGE);
    const name = (payload.companyName || "").trim();
    const existing = rows.find(row => String(row[2] || "").trim().toLowerCase() === name.toLowerCase());
    if (existing) {
      const mergedType: CompanyType = parseCompanyType(existing[1]) === payload.companyType ? parseCompanyType(existing[1]) : "Both";
      const values = [existing[0], mergedType, name.toUpperCase() || existing[2],
        payload.tin !== undefined ? payload.tin : existing[3] || "",
        payload.address !== undefined ? payload.address.trim().toUpperCase() : existing[4] || "",
        payload.latitude !== undefined && !isNaN(payload.latitude) ? String(payload.latitude) : existing[5] || "",
        payload.longitude !== undefined && !isNaN(payload.longitude) ? String(payload.longitude) : existing[6] || "",
        payload.status === "active" ? "Active" : existing[7] || "Active",
        payload.billingCompanyId ?? existing[8] ?? "", existing[9] || "", existing[10] || "", actor, now];
      await upsertSheetRows(COMPANIES_SHEET, COMPANY_HEADERS, [values]);
      return savedCompany(existing[0]);
    }
    const max = rows.reduce((n, row) => {
      const match = /^COMP-(\d+)(?:~r(\d+))?$/i.exec(row[0] || "");
      return match ? Math.max(n, Number(match[1]), Number(match[2] ?? 0)) : n;
    }, 0);
    const companyId = payload.companyId?.trim() || `COMP-${max + 1}`;
    if (rows.some(row => row[0] === companyId)) throw new Error(`Company ID "${companyId}" already exists.`);
    const values = [companyId, payload.companyType || "Supplier", name.toUpperCase(), payload.tin || "",
      (payload.address || "").trim().toUpperCase(), payload.latitude !== undefined && !isNaN(payload.latitude) ? String(payload.latitude) : "",
      payload.longitude !== undefined && !isNaN(payload.longitude) ? String(payload.longitude) : "",
      payload.status === "active" ? "Active" : "Inactive", payload.billingCompanyId || "", actor, now, actor, now];
    await upsertSheetRows(COMPANIES_SHEET, COMPANY_HEADERS, [values]);
    return savedCompany(companyId);
  });
}

async function updatePostgresCompany(payload: UpdateCompanyPayload, actor: string): Promise<Company> {
  return writeMasterData(COMPANIES_SHEET, async () => {
    const now = new Date().toISOString();
    const rows = await sheetRowsForRange(COMPANIES_RANGE);
    const rowNumber = getRowFromId(payload.id);
    const existing = rows[rowNumber - 2];
    if (!existing?.[0]) throw new Error("Company not found.");
    await validateBillingCompany(payload.billingCompanyId, payload.companyId ?? existing[0]);
    const name = payload.companyName?.trim().toLowerCase();
    if (name && rows.some((row, index) => index !== rowNumber - 2 && row[2]?.trim().toLowerCase() === name)) {
      throw new Error(`Company "${payload.companyName}" already exists. Rename it first or edit the existing record.`);
    }
    if (payload.companyId && payload.companyId !== existing[0]) {
      throw new Error("Company ID cannot be changed while records reference it.");
    }
    const values = [existing[0], payload.companyType ?? existing[1], payload.companyName !== undefined ? payload.companyName.trim().toUpperCase() : existing[2],
      payload.tin ?? existing[3] ?? "", payload.address !== undefined ? payload.address.trim().toUpperCase() : existing[4] || "",
      payload.latitude !== undefined && !isNaN(payload.latitude) ? String(payload.latitude) : existing[5] || "",
      payload.longitude !== undefined && !isNaN(payload.longitude) ? String(payload.longitude) : existing[6] || "",
      payload.status !== undefined ? (payload.status === "active" ? "Active" : "Inactive") : existing[7] || "Active",
      payload.billingCompanyId ?? existing[8] ?? "", existing[9] || "", existing[10] || "", actor, now];
    await upsertSheetRows(COMPANIES_SHEET, COMPANY_HEADERS, [values]);
    return savedCompany(existing[0]);
  });
}

async function ensureAuditColumns(sheets: Awaited<ReturnType<typeof getSheetsClient>>, spreadsheetId: string) {
  const header = await sheets.spreadsheets.values.get({ spreadsheetId, range: "Companies!J1:M1" });
  const current = (header.data.values?.[0] || []).map(v => String(v || ""));
  const wanted = ["CreatedBy", "CreatedAt", "UpdatedBy", "UpdatedAt"];
  if (current.some((v, i) => v && v !== wanted[i])) throw new Error("Companies columns J:M are already in use.");
  if (current.length < wanted.length || current.some(v => !v)) await sheets.spreadsheets.values.update({ spreadsheetId, range: "Companies!J1:M1", valueInputOption: "RAW", requestBody: { values: [wanted] } });
}

export async function addCompany(
  payload: CreateCompanyPayload,
  actor: string,
): Promise<Company> {
  if (isPostgresBackend()) return addPostgresCompany(payload, actor);
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();
    await validateBillingCompany(payload.billingCompanyId, payload.companyId);
    await ensureBillingColumn(sheets, spreadsheetId);
    await ensureAuditColumns(sheets, spreadsheetId);
    const now = new Date().toISOString();

    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: COMPANIES_RANGE,
    });
    const existingRows = response.data.values || [];

    // ── Duplicate-name merge ─────────────────────────────────────────
    // If a company with the same name already exists (case-insensitive),
    // update that row in place instead of creating a second row.
    // When the types differ (Supplier vs Customer), the merged row is
    // promoted to "Both" so adding the same company from the Suppliers
    // page and then the Customers page yields a single "Both" record.
    const incomingName = (payload.companyName || "").trim().toLowerCase();
    const matchIndex = incomingName
      ? existingRows.findIndex(
          (row) =>
            String(row[2] || "")
              .trim()
              .toLowerCase() === incomingName,
        )
      : -1;

    if (matchIndex >= 0) {
      const existingRow = existingRows[matchIndex];
      const existingType = parseCompanyType(existingRow[1]);
      const mergedType: CompanyType =
        existingType === payload.companyType ? existingType : "Both";

      const rowNumber = matchIndex + 2; // +2 because row 1 is header
      const updateRange = `${COMPANIES_SHEET}!A${rowNumber}:M${rowNumber}`;
      const updatedValues = [
        existingRow[0] || "", // keep existing CompanyId
        mergedType,
        (payload.companyName || "").trim().toUpperCase() || existingRow[2] || "",
        payload.tin !== undefined ? payload.tin : existingRow[3] || "",
        payload.address !== undefined ? payload.address.trim().toUpperCase() : existingRow[4] || "",
        payload.latitude !== undefined && !isNaN(payload.latitude)
          ? String(payload.latitude)
          : existingRow[5] || "",
        payload.longitude !== undefined && !isNaN(payload.longitude)
          ? String(payload.longitude)
          : existingRow[6] || "",
        payload.status === "active" ? "Active" : existingRow[7] || "Active",
        payload.billingCompanyId ?? existingRow[8] ?? "",
        existingRow[9] || "",
        existingRow[10] || "",
        actor,
        now,
      ];

      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: updateRange,
        valueInputOption: "USER_ENTERED",
        requestBody: {
          values: [updatedValues],
        },
      });

      return {
        id: `comp_${rowNumber}`,
        row: rowNumber,
        companyId: updatedValues[0],
        companyType: mergedType,
        companyName: updatedValues[2],
        tin: updatedValues[3],
        address: updatedValues[4],
        latitude: updatedValues[5] ? parseFloat(updatedValues[5]) : undefined,
        longitude: updatedValues[6]
          ? parseFloat(updatedValues[6])
          : undefined,
        status: parseStatus(updatedValues[7]),
        billingCompanyId: updatedValues[8] || undefined,
        createdBy: updatedValues[9] || undefined,
        createdAt: updatedValues[10] || undefined,
        updatedBy: actor,
        updatedAt: now,
      };
    }

    // ── Append new row ───────────────────────────────────────────────
    const rowCount = existingRows.length;
    const newRowNumber = rowCount + 2;

    const companyId =
      (payload.companyId || "").trim() || generateCompanyId(existingRows);

    const newRowValues = [
      companyId,
      payload.companyType || "Supplier",
      (payload.companyName || "").trim().toUpperCase(),
      payload.tin || "",
      (payload.address || "").trim().toUpperCase(),
      payload.latitude !== undefined && !isNaN(payload.latitude)
        ? String(payload.latitude)
        : "",
      payload.longitude !== undefined && !isNaN(payload.longitude)
        ? String(payload.longitude)
        : "",
      payload.status === "active" ? "Active" : "Inactive",
      payload.billingCompanyId || "",
      actor,
      now,
      actor,
      now,
    ];

    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: COMPANIES_RANGE,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [newRowValues],
      },
    });

    return {
      id: `comp_${newRowNumber}`,
      row: newRowNumber,
      companyId,
      companyType: payload.companyType || "Supplier",
      companyName: (payload.companyName || "").trim().toUpperCase(),
      tin: payload.tin || "",
      address: (payload.address || "").trim().toUpperCase(),
      latitude: payload.latitude,
      longitude: payload.longitude,
      status: payload.status,
      billingCompanyId: payload.billingCompanyId,
      createdBy: actor,
      createdAt: now,
      updatedBy: actor,
      updatedAt: now,
    };
  } catch (error) {
    console.error(`Failed to create company row in Google Sheets:`, error);
    throw error;
  }
}

export async function updateCompanyInSheets(
  payload: UpdateCompanyPayload,
  actor: string,
): Promise<Company> {
  if (isPostgresBackend()) return updatePostgresCompany(payload, actor);
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();
    await validateBillingCompany(payload.billingCompanyId, payload.companyId);
    await ensureBillingColumn(sheets, spreadsheetId);
    await ensureAuditColumns(sheets, spreadsheetId);
    const now = new Date().toISOString();

    const rowNumber = getRowFromId(payload.id);
    const updateRange = `${COMPANIES_SHEET}!A${rowNumber}:M${rowNumber}`;

    const currentDataResponse = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: updateRange,
    });
    const existingRow = currentDataResponse.data.values?.[0] || [];

    // ── Name-collision guard ─────────────────────────────────────────
    // If the edited company name already belongs to a different row, the
    // duplicate cannot be merged automatically on edit (the two rows cannot
    // be collapsed without deleting this one). Block the save with a clear
    // message so the user can instead open the master Companies page and
    // promote the existing company's type to "Both" manually.
    const incomingName = (payload.companyName ?? "").trim().toLowerCase();
    if (incomingName) {
      const allResponse = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: COMPANIES_RANGE,
      });
      const allRows = allResponse.data.values || [];
      const existingRowName = String(existingRow[2] || "")
        .trim()
        .toLowerCase();

      if (existingRowName !== incomingName) {
        const collisionIndex = allRows.findIndex(
          (row, idx) =>
            idx + 2 !== rowNumber && // skip the row being edited
            String(row[2] || "")
              .trim()
              .toLowerCase() === incomingName,
        );
        if (collisionIndex >= 0) {
          throw new Error(
            `Company "${payload.companyName}" already exists as "${allRows[collisionIndex][1]}" (row ${collisionIndex + 2}). Rename it first or edit the existing record on the Companies page instead.`,
          );
        }
      }
    }

    const updatedValues = [
      payload.companyId !== undefined
        ? payload.companyId
        : existingRow[0] || "",
      payload.companyType !== undefined
        ? payload.companyType
        : existingRow[1] || "",
      payload.companyName !== undefined
        ? payload.companyName.trim().toUpperCase()
        : existingRow[2] || "",
      payload.tin !== undefined ? payload.tin : existingRow[3] || "",
      payload.address !== undefined ? payload.address.trim().toUpperCase() : existingRow[4] || "",
      payload.latitude !== undefined && !isNaN(payload.latitude)
        ? String(payload.latitude)
        : existingRow[5] || "",
      payload.longitude !== undefined && !isNaN(payload.longitude)
        ? String(payload.longitude)
        : existingRow[6] || "",
      payload.status !== undefined
        ? payload.status === "active"
          ? "Active"
          : "Inactive"
        : existingRow[7] || "Active",
      payload.billingCompanyId ?? existingRow[8] ?? "",
      existingRow[9] || "",
      existingRow[10] || "",
      actor,
      now,
    ];

    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: updateRange,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [updatedValues],
      },
    });

    return {
      id: payload.id,
      row: rowNumber,
      companyId: updatedValues[0],
      companyType: parseCompanyType(updatedValues[1]),
      companyName: updatedValues[2],
      tin: updatedValues[3],
      address: updatedValues[4],
      latitude: updatedValues[5] ? parseFloat(updatedValues[5]) : undefined,
      longitude: updatedValues[6]
        ? parseFloat(updatedValues[6])
        : undefined,
      status: parseStatus(updatedValues[7]),
      billingCompanyId: updatedValues[8] || undefined,
      createdBy: updatedValues[9] || undefined,
      createdAt: updatedValues[10] || undefined,
      updatedBy: actor,
      updatedAt: now,
    };
  } catch (error) {
    console.error(
      `Failed to update company row ${payload.id} in Google Sheets:`,
      error,
    );
    throw error;
  }
}

export async function clearAllCompanies(): Promise<void> {
  if (isPostgresBackend()) return writeMasterData(COMPANIES_SHEET, async () => {
    try {
      await txQuery("delete from aic.companies");
    } catch (error) {
      if (pgErrorCode(error) === "23503") throw new Error("Companies are in use and can't all be deleted.");
      throw error;
    }
  });
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    await sheets.spreadsheets.values.clear({
      spreadsheetId,
      range: COMPANIES_RANGE,
    });
  } catch (error) {
    console.error("Failed to clear all companies from Google Sheets:", error);
    throw error;
  }
}

async function getSheetTabId(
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
  if (!sheet?.properties?.sheetId) {
    throw new Error(`Sheet "${sheetName}" not found in spreadsheet.`);
  }
  return sheet.properties.sheetId;
}

export async function deleteCompanyFromSheets(id: string): Promise<void> {
  if (isPostgresBackend()) return writeMasterData(COMPANIES_SHEET, async () => {
    const rows = await sheetRowsForRange(COMPANIES_RANGE);
    const companyId = rows[getRowFromId(id) - 2]?.[0];
    if (!companyId) throw new Error("Company not found.");
    await deleteMasterRecord("delete from aic.companies where company_id = $1 returning company_id", companyId, "Company");
  });
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    const rowNumber = getRowFromId(id);
    const sheetId = await getSheetTabId(sheets, spreadsheetId, COMPANIES_SHEET);

    // Physically remove the row (shift subsequent rows up).
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [
          {
            deleteDimension: {
              range: {
                sheetId,
                dimension: "ROWS",
                startIndex: rowNumber - 1, // 0-based row index
                endIndex: rowNumber, // exclusive
              },
            },
          },
        ],
      },
    });
  } catch (error) {
    console.error(
      `Failed to delete company row ${id} from Google Sheets:`,
      error,
    );
    throw error;
  }
}
