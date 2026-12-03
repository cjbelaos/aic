import { isPostgresBackend } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import { getDatabaseSpreadsheetId, getSheetsClient } from "@/lib/googleSheets";

/** The header row of one record, found by its first column. Undefined when no record matches. */
export async function findRecordRow(tab: string, lastColumn: string, matches: (id: string) => boolean): Promise<string[] | undefined> {
  const matchesRow = (row: string[]) => matches(String(row[0] ?? "").trim());
  if (isPostgresBackend()) return (await sheetRowsForRange(`${tab}!A2:${lastColumn}`)).find(matchesRow);
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const ids = (await sheets.spreadsheets.values.get({ spreadsheetId, range: `${tab}!A2:A` })).data.values ?? [];
  const index = ids.findIndex((row) => matchesRow(row as string[]));
  if (index < 0) return undefined;
  const rowNumber = index + 2; // header row
  return ((await sheets.spreadsheets.values.get({ spreadsheetId, range: `${tab}!A${rowNumber}:${lastColumn}${rowNumber}` })).data.values?.[0] ?? []) as string[];
}
