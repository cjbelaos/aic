import { masterDataRows } from "@/lib/masterDataRows";
import { isPostgresBackend } from "@/lib/db/postgres";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { deleteMasterRecord, writeMasterData } from "@/lib/masterDataTransaction";
import { getSheetsClient, getDatabaseSpreadsheetId } from "@/lib/googleSheets";
import type {
  Miscellaneous,
  CreateMiscellaneousInput,
  UpdateMiscellaneousInput,
} from "@/types/miscellaneous";

const SHEET_NAME = "Miscellaneous";
const RANGE = `${SHEET_NAME}!A2:B`; // A=Code, B=Description

async function getSpreadsheetId(): Promise<string> {
  return await getDatabaseSpreadsheetId();
}

export async function getAllMiscellaneous(): Promise<Miscellaneous[]> {
  const rows = await masterDataRows(RANGE);
  return rows
    .map((row) => ({
      code: (row[0] || "").toString().trim(),
      description: (row[1] || "").toString().trim(),
    }))
    .filter((m) => m.code && m.description);
}

export async function addMiscellaneous(
  input: CreateMiscellaneousInput,
): Promise<Miscellaneous> {
  if (isPostgresBackend()) return writeMasterData(SHEET_NAME, async () => {
    const item = { code: input.code.trim().toUpperCase(), description: input.description.trim() };
    if (!item.code) throw new Error("Code is required.");
    if (!item.description) throw new Error("Description is required.");
    if ((await getAllMiscellaneous()).some(row => row.code === item.code)) throw new Error(`Miscellaneous code "${item.code}" already exists.`);
    await upsertSheetRows(SHEET_NAME, ["Code", "Description"], [[item.code, item.description]]);
    return item;
  });
  const spreadsheetId = await getSpreadsheetId();
  const sheets = await getSheetsClient();
  const item: Miscellaneous = {
    code: input.code.trim().toUpperCase(),
    description: input.description.trim(),
  };
  if (!item.code) throw new Error("Code is required.");
  if (!item.description) throw new Error("Description is required.");

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${SHEET_NAME}!A:B`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[item.code, item.description]] },
  });
  return item;
}

export async function updateMiscellaneous(
  input: UpdateMiscellaneousInput,
): Promise<Miscellaneous> {
  if (isPostgresBackend()) return writeMasterData(SHEET_NAME, async () => {
    const current = (await getAllMiscellaneous()).find(row => row.code === input.code);
    if (!current) throw new Error(`Miscellaneous code "${input.code}" not found.`);
    const updated = { ...current, description: input.description !== undefined ? input.description.trim() : current.description };
    await upsertSheetRows(SHEET_NAME, ["Code", "Description"], [[updated.code, updated.description]]);
    return updated;
  });
  const spreadsheetId = await getSpreadsheetId();
  const all = await getAllMiscellaneous();
  const index = all.findIndex((m) => m.code === input.code);
  if (index === -1)
    throw new Error(`Miscellaneous code "${input.code}" not found.`);
  const rowNumber = index + 2;

  const current = all[index];
  const updated: Miscellaneous = {
    code: current.code,
    description:
      input.description !== undefined
        ? input.description.trim()
        : current.description,
  };

  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${SHEET_NAME}!A${rowNumber}:B${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[updated.code, updated.description]] },
  });
  return updated;
}

export async function deleteMiscellaneous(code: string): Promise<void> {
  if (isPostgresBackend()) return writeMasterData(SHEET_NAME, () =>
    deleteMasterRecord("delete from aic.miscellaneous where code = $1 returning code", code, "Miscellaneous code"));
  const spreadsheetId = await getSpreadsheetId();
  const all = await getAllMiscellaneous();
  const index = all.findIndex((m) => m.code === code);
  if (index === -1) throw new Error(`Miscellaneous code "${code}" not found.`);
  const rowNumber = index + 2;

  const sheets = await getSheetsClient();
  const spreadsheet = await sheets.spreadsheets.get({ spreadsheetId });
  const sheet = spreadsheet.data.sheets?.find(
    (s) => s.properties?.title === SHEET_NAME,
  );
  const sheetId = sheet?.properties?.sheetId;
  if (sheetId === undefined)
    throw new Error(`Sheet "${SHEET_NAME}" not found.`);

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId,
              dimension: "ROWS",
              startIndex: rowNumber - 1,
              endIndex: rowNumber,
            },
          },
        },
      ],
    },
  });
}
