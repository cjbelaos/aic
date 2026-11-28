import { masterDataRows } from "@/lib/masterDataRows";
import { isPostgresBackend, txQuery } from "@/lib/db/postgres";
import { deleteMasterRecord, writeMasterData } from "@/lib/masterDataTransaction";
import { getSheetsClient, getDatabaseSpreadsheetId } from "@/lib/googleSheets";
import {
  CompanyContact,
  CreateCompanyContactPayload,
  UpdateCompanyContactPayload,
} from "@/types/companyContact";

const CONTACTS_SHEET = "CompanyContacts";
const CONTACTS_RANGE = `${CONTACTS_SHEET}!A2:F`; // A:contactId, B:companyId, C:fullName, D:email, E:phone, F:isPrimary

function getRowFromId(id: string): number {
  const rowStr = id.replace("cont_", "");
  const rowNum = parseInt(rowStr, 10);
  if (isNaN(rowNum)) {
    throw new Error(`Invalid Company Contact ID format: ${id}`);
  }
  return rowNum + 1; // cont_1 → sheet row 2, cont_2 → sheet row 3, etc.
}

/**
 * Next stored ContactId (column A). Uses the highest existing cont_<n> rather
 * than the row count: deleting a contact removes its row, so a count-based ID
 * would hand out an ID that another contact still holds.
 */
export function nextContactId(rows: unknown[][]): string {
  let max = 0;
  for (const row of rows) {
    const match = /^cont_(\d+)(?:~r(\d+))?$/i.exec(String(row[0] ?? "").trim());
    if (match) max = Math.max(max, Number(match[1]), Number(match[2] ?? 0));
  }
  return `cont_${max + 1}`;
}

function parseIsPrimary(value: string | undefined): boolean {
  if (value === undefined || value === "") return false;
  const v = value.trim().toLowerCase();
  return v === "true" || v === "yes" || v === "1" || v === "primary";
}

/** Force a value to be treated as text in Google Sheets by prefixing with apostrophe if it looks numeric. */
function forceText(value: string): string {
  return /^\d/.test(value) ? `'${value}` : value;
}

export async function getCompanyContacts(): Promise<CompanyContact[]> {
  try {
    const rows = await masterDataRows(CONTACTS_RANGE);

    if (!rows || rows.length === 0) {
      return [];
    }

    return rows.map((row, index): CompanyContact => {
      return {
        id: `cont_${index + 1}`,
        contactId: row[0] || "",
        companyId: row[1] || "",
        fullName: row[2] || "",
        email: row[3] || "",
        phone: row[4] || "",
        isPrimary: parseIsPrimary(row[5]),
      };
    });
  } catch (error) {
    console.error(
      "Failed to fetch company contacts from Google Sheets:",
      error,
    );
    throw error;
  }
}

export async function getCompanyContactsByCompany(
  companyId: string,
): Promise<CompanyContact[]> {
  const all = await getCompanyContacts();
  return all.filter((c) => c.companyId === companyId);
}

export async function addCompanyContact(
  payload: CreateCompanyContactPayload,
): Promise<CompanyContact> {
  if (isPostgresBackend()) return writeMasterData(CONTACTS_SHEET, async () => {
    const rows = await masterDataRows(CONTACTS_RANGE);
    const contactId = payload.contactId || nextContactId(rows);
    await txQuery(
      "insert into aic.company_contacts (contact_id, company_id, full_name, email, phone, is_primary) values ($1, $2, $3, $4, $5, $6)",
      [contactId, payload.companyId || null, payload.fullName, payload.email || null, payload.phone || null, payload.isPrimary],
    );
    return findSavedContact(contactId);
  });
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: CONTACTS_RANGE,
    });
    const existingRows = response.data.values || [];
    const rowCount = existingRows.length;
    const newRowNumber = rowCount + 2; // actual sheet row (row 1 = header)
    const seqNumber = rowCount + 1; // row position of the appended contact (its `id`)

    const newRowValues = [
      payload.contactId || nextContactId(existingRows),
      payload.companyId || "",
      payload.fullName || "",
      payload.email || "",
      forceText(payload.phone || ""),
      payload.isPrimary ? "TRUE" : "FALSE",
    ];

    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: CONTACTS_RANGE,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [newRowValues],
      },
    });

    return {
      id: `cont_${seqNumber}`,
      contactId: newRowValues[0],
      companyId: payload.companyId || "",
      fullName: payload.fullName,
      email: payload.email || "",
      phone: payload.phone || "",
      isPrimary: payload.isPrimary,
    };
  } catch (error) {
    console.error(
      `Failed to create company contact row in Google Sheets:`,
      error,
    );
    throw error;
  }
}

async function findSavedContact(contactId: string): Promise<CompanyContact> {
  const saved = (await getCompanyContacts()).find(contact => contact.contactId === contactId);
  if (!saved) throw new Error("Company contact not found.");
  return saved;
}

async function resolveContact(id: string): Promise<CompanyContact> {
  const contact = (await getCompanyContacts()).find(row => row.id === id);
  if (!contact) throw new Error("Company contact not found.");
  return contact;
}

export async function updateCompanyContactInSheets(
  payload: UpdateCompanyContactPayload,
): Promise<CompanyContact> {
  if (isPostgresBackend()) return writeMasterData(CONTACTS_SHEET, async () => {
    const current = await resolveContact(payload.id);
    const contactId = payload.contactId ?? current.contactId;
    await txQuery(
      `update aic.company_contacts set contact_id = $2,
         company_id = case when $3::text is null then company_id else nullif($3, '') end,
         full_name = coalesce($4, full_name), email = coalesce($5, email),
         phone = coalesce($6, phone), is_primary = coalesce($7, is_primary)
       where contact_id = $1`,
      [current.contactId, contactId, payload.companyId === current.companyId ? null : payload.companyId,
        payload.fullName, payload.email, payload.phone, payload.isPrimary],
    );
    const saved = await findSavedContact(contactId);
    if (payload.companyId !== undefined && saved.companyId !== payload.companyId) {
      // PostgreSQL: import_raw is immutable. See the orphan-link decision in the migration report.
      throw new Error("This imported company link cannot be cleared. Assign an existing company instead.");
    }
    return saved;
  });
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    const rowNumber = getRowFromId(payload.id);
    const updateRange = `${CONTACTS_SHEET}!A${rowNumber}:F${rowNumber}`;

    const currentDataResponse = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: updateRange,
    });
    const existingRow = currentDataResponse.data.values?.[0] || [];

    const updatedValues = [
      payload.contactId !== undefined
        ? payload.contactId
        : existingRow[0] || "",
      payload.companyId !== undefined
        ? payload.companyId
        : existingRow[1] || "",
      payload.fullName !== undefined ? payload.fullName : existingRow[2] || "",
      payload.email !== undefined ? payload.email : existingRow[3] || "",
      payload.phone !== undefined ? forceText(payload.phone) : existingRow[4] || "",
      payload.isPrimary !== undefined
        ? payload.isPrimary
          ? "TRUE"
          : "FALSE"
        : existingRow[5] || "FALSE",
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
      contactId: updatedValues[0],
      companyId: updatedValues[1],
      fullName: updatedValues[2],
      email: updatedValues[3],
      phone: updatedValues[4],
      isPrimary: parseIsPrimary(updatedValues[5]),
    };
  } catch (error) {
    console.error(
      `Failed to update company contact row ${payload.id} in Google Sheets:`,
      error,
    );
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

export async function deleteCompanyContactFromSheets(
  id: string,
): Promise<void> {
  if (isPostgresBackend()) return writeMasterData(CONTACTS_SHEET, async () => {
    const current = await resolveContact(id);
    await deleteMasterRecord("delete from aic.company_contacts where contact_id = $1 returning contact_id", current.contactId, "Company contact");
  });
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    const rowNumber = getRowFromId(id);
    const sheetId = await getSheetTabId(sheets, spreadsheetId, CONTACTS_SHEET);

    // Physically remove the contact row (shift subsequent rows up).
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
      `Failed to delete company contact row ${id} from Google Sheets:`,
      error,
    );
    throw error;
  }
}
