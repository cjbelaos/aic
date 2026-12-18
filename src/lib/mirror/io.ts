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

/**
 * How a cell is stored in the live workbook: the Sheets-era app wrote numbers, booleans and dates as real values
 * (rehearsal 19 Dec 2026), so text-only writes would turn them into text and break formulas, sorting and dashboards.
 * "date" cells go in as entered (USER_ENTERED) so Sheets reads them as dates; the others are RAW and typed.
 */
export type CellKind = "text" | "number" | "boolean" | "date";
const KIND_OF_TYPE: Record<string, CellKind> = { integer: "number", numeric: "number", boolean: "boolean", date: "date" };
export function columnKind(title: string, col: number): CellKind {
  const def = SHEET_COLUMNS[title];
  const header = def?.headers[col];
  return (header !== undefined && KIND_OF_TYPE[def.targets[header]?.type ?? ""]) || "text";
}
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
/** The value to send for a RAW cell. Anything that is not exactly a number or a boolean stays text. */
export function typedCell(text: string, kind: CellKind): string | number | boolean {
  if (kind === "number" && PLAIN_NUMBER.test(text) && text.replace(/[-.]/g, "").replace(/^0+/, "").length <= 15) return Number(text);
  if (kind === "boolean" && (text === "TRUE" || text === "FALSE")) return text === "TRUE";
  return text;
}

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

      // Text goes in RAW, exactly as given (a value starting with = + - or @ is not read as a formula). Numbers and booleans
      // go in RAW as real values; dates go in USER_ENTERED so Sheets reads them as dates (see CellKind).
      const raw: { range: string; values: (string | number | boolean)[][] }[] = [];
      const entered: { range: string; values: string[][] }[] = [];
      const put = (row: number, values: string[]) => {
        for (const run of updateRuns(values, plan.protectedColumns)) {
          // split the run where the cell kind switches between "date" and the rest
          let from = 0;
          for (let i = 1; i <= run.values.length; i++) {
            const dateAt = (k: number) => columnKind(title, run.startCol + k) === "date";
            if (i < run.values.length && dateAt(i) === dateAt(from)) continue;
            const part = run.values.slice(from, i);
            const startCol = run.startCol + from;
            if (dateAt(from)) entered.push({ range: rangeFor(title, row, startCol, part.length), values: [part] });
            else raw.push({ range: rangeFor(title, row, startCol, part.length), values: [part.map((cell, k) => typedCell(cell, columnKind(title, startCol + k)))] });
            from = i;
          }
        }
      };
      for (const update of plan.updates) put(update.row, update.values);
      plan.appends.forEach((values, i) => put(plan.lastRow + 1 + i, values.filter((_, col) => !plan.protectedColumns.includes(col))));
      if (raw.length) await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data: raw } });
      if (entered.length) await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "USER_ENTERED", data: entered } });

      if (plan.deletes.length) {
        const requests = plan.deletes.map((row) => ({ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: row - 1, endIndex: row } } }));
        await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
      }
    }),
  };
}
