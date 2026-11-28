import { isPostgresBackend } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import { getDatabaseSpreadsheetId, getSheetsClient } from "@/lib/googleSheets";

export async function masterDataRows(range: string): Promise<string[][]> {
  if (isPostgresBackend()) return sheetRowsForRange(range);
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const response = await sheets.spreadsheets.values.get({ spreadsheetId, range });
  return response.data.values ?? [];
}
