import type { sheets_v4 } from "googleapis";
import { getSheetsClient, withMirrorWrites } from "@/lib/googleSheets";
import { SHEET_COLUMNS } from "@/lib/db/sheetColumns.generated";
import { updateRuns, type BatchPlan } from "@/lib/mirror/plan";

/** The only door from the mirror to Google Sheets, so tests can swap in an in-memory workbook. */
export interface SheetIO {
  /** Every row of the tab as the Sheets API shows it (FORMATTED_VALUE); row 1 is the header. A missing tab reads as no rows. */
  readTab(spreadsheetId: string, title: string): Promise<string[][]>;
  /** Writes one tab's plan: updates and appends first (one request), then the row deletes bottom-up (one request). */
  applyBatch(spreadsheetId: string, title: string, plan: BatchPlan): Promise<void>;
}

const quote = (title: string) => `'${title.replace(/'/g, "''")}'`;
function columnLetters(index: number): string {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}
const rangeFor = (title: string, row: number, startCol: number, width: number) =>
  `${quote(title)}!${columnLetters(startCol)}${row}:${columnLetters(startCol + width - 1)}${row}`;

export function sheetsIO(getClient: () => Promise<sheets_v4.Sheets> = getSheetsClient): SheetIO {
  return {
    async readTab(spreadsheetId, title) {
      const sheets = await getClient();
      try {
        const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: quote(title), valueRenderOption: "FORMATTED_VALUE" });
        return (response.data.values ?? []).map((row) => row.map((cell) => String(cell ?? "")));
      } catch (error) {
        if (/unable to parse range/i.test(String((error as Error)?.message))) return []; // the tab does not exist yet
        throw error;
      }
    },

    applyBatch: (spreadsheetId, title, plan) => withMirrorWrites(async () => {
      const sheets = await getClient();
      const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(sheetId,title,gridProperties(rowCount))" });
      let sheet = meta.data.sheets?.map((s) => s.properties).find((p) => p?.title === title);
      const needRows = plan.lastRow + plan.appends.length;

      let justCreated = false;
      if (!sheet) {
        justCreated = true;
        // A tab the app creates on first use (for example ProductRenames): the mirror creates it with the live headers.
        const headers = SHEET_COLUMNS[title]?.headers;
        if (!headers) throw new Error(`The tab "${title}" does not exist in the spreadsheet and is not a known mirror tab.`);
        const created = await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ addSheet: { properties: { title, gridProperties: { rowCount: Math.max(needRows, 2), columnCount: headers.length } } } }] } });
        sheet = created.data.replies?.[0]?.addSheet?.properties ?? undefined;
        await sheets.spreadsheets.values.update({ spreadsheetId, range: rangeFor(title, 1, 0, headers.length), valueInputOption: "RAW", requestBody: { values: [headers] } });
      }
      const sheetId = sheet?.sheetId;
      if (sheetId === undefined || sheetId === null) throw new Error(`Could not find the id of the tab "${title}".`);

      // Appends go to the row after the last one the row map knows. If anything is already there (a row someone
      // typed, or an earlier write whose bookkeeping was lost), stop: writing would overwrite it (final review I1).
      if (plan.appends.length && !justCreated) {
        const below = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${quote(title)}!A${plan.lastRow + 1}:A`, valueRenderOption: "FORMATTED_VALUE" }).catch(() => null);
        const occupied = (below?.data.values ?? []).some((row) => row.some((cell) => String(cell ?? "") !== ""));
        if (occupied) throw new Error(`The tab "${title}" has rows below row ${plan.lastRow} that are not in the row map; reconcile it before appending.`);
      }

      const rowCount = sheet?.gridProperties?.rowCount ?? 0;
      if (needRows > rowCount) {
        await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ appendDimension: { sheetId, dimension: "ROWS", length: needRows - rowCount } }] } });
      }

      // RAW: the text goes in exactly as given (a value starting with = + - or @ is not read as a formula).
      const data: { range: string; values: string[][] }[] = [];
      for (const update of plan.updates) {
        for (const run of updateRuns(update.values, plan.protectedColumns)) data.push({ range: rangeFor(title, update.row, run.startCol, run.values.length), values: [run.values] });
      }
      plan.appends.forEach((values, i) => {
        const kept = values.filter((_, col) => !plan.protectedColumns.includes(col));
        for (const run of updateRuns(kept, plan.protectedColumns)) data.push({ range: rangeFor(title, plan.lastRow + 1 + i, run.startCol, run.values.length), values: [run.values] });
      });
      if (data.length) await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data } });

      if (plan.deletes.length) {
        const requests = plan.deletes.map((row) => ({ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: row - 1, endIndex: row } } }));
        await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
      }
    }),
  };
}
