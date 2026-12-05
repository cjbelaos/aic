// Adds ReceiptItems AG (FTIControlNo), AH (NoReceiptNumber) and AI:AK (Non-VAT reason and
// confirmation), and fills only AG from the parent liquidation. Preview by default; --apply writes only the reviewed preview.
// Safe to rerun: only missing headers and wrong AG values are changed.
import { google } from "googleapis";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const HEADERS = [
  [32, "AG", "FTIControlNo"], [33, "AH", "NoReceiptNumber"], [34, "AI", "NonVatReason"],
  [35, "AJ", "NonVatConfirmedBy"], [36, "AK", "NonVatConfirmedAt"],
];
const PREVIEW = "tmp/receipt-fti-columns.json";

export function planFtiColumns(receiptValues, liquidationValues) {
  const cell = (row, index) => String(row?.[index] ?? "").trim();
  const headers = [];
  for (const [index, column, name] of HEADERS) {
    const current = cell(receiptValues[0], index);
    if (!current) headers.push({ range: `ReceiptItems!${column}1`, value: name });
    else if (current !== name) throw new Error(`Unexpected header in ${column}1: ${current}`);
  }
  const controlNos = new Map(liquidationValues.slice(1).map((row) => [cell(row, 0), cell(row, 1)]));
  const changes = [];
  receiptValues.forEach((row, i) => {
    const receiptItemId = cell(row, 0);
    if (i === 0 || !receiptItemId) return;
    const value = controlNos.get(cell(row, 1)) ?? "";
    if (cell(row, 32) !== value) changes.push({ range: `ReceiptItems!AG${i + 1}`, receiptItemId, value });
  });
  return { headers, changes };
}

/** Env files often store the PEM with literal backslash-n sequences. */
export function normalizePrivateKey(key) {
  return key.replace(/\\n/g, "\n");
}

export function createSheetsClient(apply) {
  const env = process.env;
  const saKey = env.GOOGLE_SERVICE_ACCOUNT_KEY
    || (env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE ? readFileSync(env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE, "utf8") : "")
    || env.GOOGLE_PRIVATE_KEY || "";
  let email = env.GOOGLE_SERVICE_ACCOUNT_EMAIL || "aic-service-account@aic-nextjs-sheets-db-501208.iam.gserviceaccount.com";
  let key = saKey.trim();
  if (key.startsWith("{")) {
    const parsed = JSON.parse(key);
    email = parsed.client_email || email;
    key = parsed.private_key;
  }
  if (!key) throw new Error("No Google service account credentials found.");
  const scope = `https://www.googleapis.com/auth/spreadsheets${apply ? "" : ".readonly"}`;
  const auth = new google.auth.JWT({ email, key: normalizePrivateKey(key), scopes: [scope] });
  return google.sheets({ version: "v4", auth });
}

async function main() {
  const apply = process.argv.includes("--apply");
  const spreadsheetId = process.env.GOOGLE_SHEET_ID_DATABASE;
  if (!spreadsheetId) throw new Error("Missing database spreadsheet ID");
  const sheets = createSheetsClient(apply);
  const read = async () => {
    const result = await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges: ["ReceiptItems", "Liquidations"] });
    const [receipts, liquidations] = result.data.valueRanges.map((range) => range.values || []);
    return planFtiColumns(receipts, liquidations);
  };
  const plan = await read();
  mkdirSync("tmp", { recursive: true });
  if (!apply) {
    writeFileSync(PREVIEW, JSON.stringify(plan, null, 2));
    console.log(JSON.stringify({ headers: plan.headers.length, changes: plan.changes.length,
      filled: plan.changes.filter((c) => c.value).length, report: PREVIEW }, null, 2));
    return;
  }
  const approved = JSON.parse(readFileSync(PREVIEW, "utf8"));
  if (JSON.stringify(approved) !== JSON.stringify(plan)) {
    throw new Error("The sheet changed since the preview. Run the preview again before applying.");
  }
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties" });
  const grid = meta.data.sheets.find((sheet) => sheet.properties.title === "ReceiptItems").properties;
  const missing = HEADERS.at(-1)[0] + 1 - grid.gridProperties.columnCount;
  if (missing > 0) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: {
      requests: [{ appendDimension: { sheetId: grid.sheetId, dimension: "COLUMNS", length: missing } }],
    } });
  }
  const data = [...plan.headers, ...plan.changes].map((change) => ({ range: change.range, values: [[change.value]] }));
  if (data.length) {
    await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data } });
  }
  const remaining = await read();
  console.log(`Applied ${data.length} cells. Remaining: ${remaining.headers.length} headers, ${remaining.changes.length} values.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
