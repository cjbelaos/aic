import { getSheetsClient, getDatabaseSpreadsheetId } from "@/lib/googleSheets";
import { isPostgresBackend } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { deleteMasterRecord, writeMasterData } from "@/lib/masterDataTransaction";
import type {
  Position,
  CreatePositionInput,
  UpdatePositionInput,
} from "@/types/position";

const SHEET_NAME = "Positions";
const RANGE = `${SHEET_NAME}!A2:B`; // positionId (number), positionTitle

async function getSpreadsheetId(): Promise<string> {
  return await getDatabaseSpreadsheetId();
}

function rowToPosition(row: string[]): Position | null {
  const title = (row[1] || "").trim();
  if (!title) return null;
  return {
    positionId: parseInt(row[0] || "0", 10),
    positionTitle: title,
  };
}

export async function getPositions(): Promise<Position[]> {
  const rows = isPostgresBackend()
    ? await sheetRowsForRange(RANGE)
    : (await (await getSheetsClient()).spreadsheets.values.get({ spreadsheetId: await getSpreadsheetId(), range: RANGE })).data.values;
  return (rows || [])
    .map(rowToPosition)
    .filter((p): p is Position => p !== null && p.positionId > 0);
}

export async function getPositionById(id: number): Promise<Position | null> {
  const positions = await getPositions();
  return positions.find((p) => p.positionId === id) ?? null;
}

export async function addPosition(
  input: CreatePositionInput,
): Promise<Position> {
  if (isPostgresBackend()) return writeMasterData(SHEET_NAME, async () => {
    const title = input.positionTitle.trim();
    if (!title) throw new Error("Position title is required.");
    const existing = await getPositions();
    const positionId = Math.max(0, ...existing.map(row => row.positionId)) + 1;
    await upsertSheetRows(SHEET_NAME, ["PositionId", "PositionTitle"], [[String(positionId), title]]);
    return { positionId, positionTitle: title };
  });
  const spreadsheetId = await getSpreadsheetId();
  const title = input.positionTitle.trim();
  if (!title) throw new Error("Position title is required.");

  const existing = await getPositions();
  const maxId = existing.reduce((max, p) => Math.max(max, p.positionId), 0);
  const pos: Position = {
    positionId: maxId + 1,
    positionTitle: title,
  };

  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${SHEET_NAME}!A:B`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [[String(pos.positionId), pos.positionTitle]],
    },
  });

  return pos;
}

export async function updatePosition(
  id: number,
  input: UpdatePositionInput,
): Promise<Position> {
  if (isPostgresBackend()) return writeMasterData(SHEET_NAME, async () => {
    const current = await getPositionById(id);
    if (!current) throw new Error("Position not found.");
    const updated = { ...current, positionTitle: input.positionTitle !== undefined ? input.positionTitle.trim() : current.positionTitle };
    await upsertSheetRows(SHEET_NAME, ["PositionId", "PositionTitle"], [[String(id), updated.positionTitle]]);
    return updated;
  });
  const spreadsheetId = await getSpreadsheetId();
  const positions = await getPositions();
  const rowIndex = positions.findIndex((p) => p.positionId === id);
  if (rowIndex === -1) throw new Error("Position not found.");

  const rowNumber = rowIndex + 2;
  const current = positions[rowIndex];

  const updated: Position = {
    positionId: current.positionId,
    positionTitle:
      input.positionTitle !== undefined
        ? input.positionTitle.trim()
        : current.positionTitle,
  };

  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${SHEET_NAME}!A${rowNumber}:B${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [[String(updated.positionId), updated.positionTitle]],
    },
  });

  return updated;
}

export async function deletePosition(id: number): Promise<void> {
  if (isPostgresBackend()) return writeMasterData(SHEET_NAME, () =>
    deleteMasterRecord("delete from aic.positions where position_id = $1 returning position_id", id, "Position"));
  const spreadsheetId = await getSpreadsheetId();
  const positions = await getPositions();
  const rowIndex = positions.findIndex((p) => p.positionId === id);
  if (rowIndex === -1) throw new Error("Position not found.");

  const rowNumber = rowIndex + 2;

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
