// Creates the formula-driven ReceiptItems_Accounting tab for copying into the
// accounting Excel file. The app never reads or writes it. Preview by default;
// --apply creates the tab and refuses if it already exists.
import { pathToFileURL } from "node:url";
import { createSheetsClient } from "./migrate-receipt-fti-columns.mjs";

const TITLE = "ReceiptItems_Accounting";
const HEADERS = [
  "FTI ControlNo", "Date - SI", "SI Number", "Date - BI", "BI No", "Date - OR", "OR No.", "Date - Others",
  "Ref No.", "TIN", "Supplier Name", "ADDRESS", "Check No.", "CV No.", "Particulars", "Gross Amount", "VAT",
  "EWT", "REMARKS", "Date - DR", "DR No.", "Date - CR", "CR No.",
];
const DATE_COLUMNS = [1, 3, 5, 7, 19, 21];
const MONEY_COLUMNS = [15, 16, 17];
const ROWS = 10000;

export function buildAccountingTab() {
  const formula = "=ARRAYFORMULA(LET("
    + "data,ReceiptItems!A2:AH,"
    + 'status,XLOOKUP(CHOOSECOLS(data,2),Liquidations!A2:A,Liquidations!E2:E,""),'
    + 'kept,FILTER(data,CHOOSECOLS(data,1)<>"",status="APPROVED"),'
    + 'gross,IF(CHOOSECOLS(kept,26)="",CHOOSECOLS(kept,6)+CHOOSECOLS(kept,27)+CHOOSECOLS(kept,28),CHOOSECOLS(kept,26)),'
    + 'blank,IF(CHOOSECOLS(kept,1)="","",""),'
    + "HSTACK(CHOOSECOLS(kept,33,9,8,15,14,17,16,18,19,20,21,22,23,24,25),gross,CHOOSECOLS(kept,27,28),blank,CHOOSECOLS(kept,11,10,13,12))))";
  return { title: TITLE, headers: HEADERS, formula };
}

/** The formula reads A:AH, so the column migration has to come first. */
export function assertColumnsMigrated(headerRow) {
  if (headerRow[32] !== "FTIControlNo" || headerRow[33] !== "NoReceiptNumber") {
    throw new Error("Run scripts/migrate-receipt-fti-columns.mjs --apply first. Nothing was changed.");
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  const spreadsheetId = process.env.GOOGLE_SHEET_ID_DATABASE;
  if (!spreadsheetId) throw new Error("Missing database spreadsheet ID");
  const sheets = createSheetsClient(apply);
  const tab = buildAccountingTab();
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties.title" });
  if (meta.data.sheets.some((sheet) => sheet.properties.title === TITLE)) {
    throw new Error(`${TITLE} already exists. Nothing was changed.`);
  }
  if (!apply) {
    console.log(JSON.stringify(tab, null, 2));
    return;
  }
  const header = await sheets.spreadsheets.values.get({ spreadsheetId, range: "ReceiptItems!1:1" });
  assertColumnsMigrated(header.data.values?.[0] || []);
  const added = await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ addSheet: {
    properties: { title: TITLE, gridProperties: { rowCount: ROWS, columnCount: HEADERS.length, frozenRowCount: 1 } },
  } }] } });
  const sheetId = added.data.replies[0].addSheet.properties.sheetId;
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "USER_ENTERED", data: [
    { range: `${TITLE}!A1`, values: [tab.headers] },
    { range: `${TITLE}!A2`, values: [[tab.formula]] },
  ] } });
  const format = (column, type, pattern) => ({ repeatCell: {
    range: { sheetId, startRowIndex: 1, startColumnIndex: column, endColumnIndex: column + 1 },
    cell: { userEnteredFormat: { numberFormat: { type, pattern } } },
    fields: "userEnteredFormat.numberFormat",
  } });
  await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [
    ...DATE_COLUMNS.map((column) => format(column, "DATE", "yyyy-mm-dd")),
    ...MONEY_COLUMNS.map((column) => format(column, "NUMBER", "#,##0.00")),
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
      cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: "userEnteredFormat.textFormat.bold" } },
    { addProtectedRange: { protectedRange: { range: { sheetId }, warningOnly: true, description: "Filled by formula" } } },
  ] } });

  const result = await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges: [TITLE, "ReceiptItems", "Liquidations"] });
  const [shown, receipts, liquidations] = result.data.valueRanges.map((range) => range.values || []);
  const errors = shown.flat().filter((value) => /^#(REF!|N\/A|VALUE!|NAME\?|ERROR!|DIV\/0!|NUM!|SPILL!)$/.test(value));
  const approved = new Set(liquidations.slice(1).filter((row) => String(row[4]).toUpperCase() === "APPROVED").map((row) => row[0]));
  const expected = receipts.slice(1).filter((row) => row[0] && approved.has(row[1])).length;
  console.log(`Rows shown: ${shown.length - 1}; approved receipts: ${expected}; error cells: ${errors.length}.`);
  if (errors.length || shown.length - 1 !== expected) {
    console.error(`Check failed. Delete the ${TITLE} tab by hand before running this again.`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
