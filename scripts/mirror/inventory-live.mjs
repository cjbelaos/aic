// Read-only inventory of the live workbooks for the Sheets mirror (plan Task 1).
//
//   node --env-file=.env.local scripts/mirror/inventory-live.mjs     (run from C:/Users/chris/aic)
//
// Uses the spreadsheets.readonly scope. For each workbook and tab it records the header row,
// column count and which columns hold formulas in rows 2 to 4. No cell values are printed or
// stored except header names. Output: tmp/mirror/inventory.json (git-ignored).
import { google } from "googleapis";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";

const WORKBOOKS = {
  database: ["GOOGLE_SHEET_ID_DATABASE", process.env.GOOGLE_SHEET_ID_DATABASE],
  fti: ["GOOGLE_SHEET_ID_FTI", process.env.GOOGLE_SHEET_ID_FTI],
  newflow: ["GOOGLE_SHEET_ID_NEWFLOW", process.env.GOOGLE_SHEET_ID_NEWFLOW],
  salesOrderTracker: ["SALES_ORDER_DESTINATION_SPREADSHEET_ID", process.env.SALES_ORDER_DESTINATION_SPREADSHEET_ID],
  serviceInvoiceAndProformaTracker: ["SERVICE_INVOICE_TRACKER_SPREADSHEET_ID", process.env.SERVICE_INVOICE_TRACKER_SPREADSHEET_ID || "1izCz-qWLqLhAxOeUtn8qp11iLpdxRn3qnhxumutB43A"],
  clientDirectory: ["SERVICE_INVOICE_DIRECTORY_SPREADSHEET_ID", process.env.SERVICE_INVOICE_DIRECTORY_SPREADSHEET_ID || "14G57IKQ73FCxjZyba216vZlsbsqPYsgPGsjVKzcyzwY"],
};

function auth() {
  const scopes = ["https://www.googleapis.com/auth/spreadsheets.readonly"];
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const file = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_KEY || (file && existsSync(file) ? readFileSync(file, "utf8") : process.env.GOOGLE_PRIVATE_KEY);
  if (!raw) throw new Error("No service-account credential configured.");
  const t = raw.trim();
  if (t.startsWith("{")) { const j = JSON.parse(t); return new google.auth.JWT({ email: j.client_email || email, key: j.private_key, scopes }); }
  return new google.auth.JWT({ email, key: t.replace(/\\n/g, "\n"), scopes });
}

const q = (name) => `'${name.replace(/'/g, "''")}'`;
const colLetter = (i) => { let s = ""; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const sheets = google.sheets({ version: "v4", auth: auth() });
const out = { capturedAt: new Date().toISOString(), workbooks: {} };

for (const [key, [spreadsheetEnv, id]] of Object.entries(WORKBOOKS)) {
  if (!id) { out.workbooks[key] = { spreadsheetEnv, error: "not configured" }; console.log(`${key}: not configured`); continue; }
  try {
    const meta = await sheets.spreadsheets.get({ spreadsheetId: id, fields: "sheets.properties(title,gridProperties,hidden)" });
    const tabs = meta.data.sheets.map((s) => s.properties);
    const res = await sheets.spreadsheets.values.batchGet({
      spreadsheetId: id, ranges: tabs.map((t) => `${q(t.title)}!1:4`), valueRenderOption: "FORMULA",
    });
    const result = {};
    tabs.forEach((t, i) => {
      const rows = res.data.valueRanges[i].values || [];
      let headerRow = rows.findIndex((r) => r.some((c) => String(c).trim() !== "")) + 1; // 0 when empty
      const header = (rows[headerRow - 1] || []).map((h) => { const s = String(h); return s.length > 60 ? "<long>" : s; });
      const formulaColumns = new Set();
      rows.slice(Math.max(headerRow, 1)).forEach((r) => r.forEach((v, c) => { if (String(v).startsWith("=")) formulaColumns.add(c); }));
      result[t.title] = {
        headerRow, columns: header.length, hidden: !!t.hidden,
        formulaColumns: [...formulaColumns].sort((a, b) => a - b),
        formulaLetters: [...formulaColumns].sort((a, b) => a - b).map((c) => `${colLetter(c)}:${header[c] || "?"}`),
      };
    });
    out.workbooks[key] = { spreadsheetEnv, tabs: result };
    console.log(`${key}: ${tabs.length} tabs`);
  } catch (e) {
    out.workbooks[key] = { spreadsheetEnv, error: e?.response?.status ? `HTTP ${e.response.status}` : String(e.message).slice(0, 120) };
    console.log(`${key}: ${out.workbooks[key].error}`);
  }
}
mkdirSync("tmp/mirror", { recursive: true });
writeFileSync("tmp/mirror/inventory.json", JSON.stringify(out, null, 2));
console.log("wrote tmp/mirror/inventory.json");
