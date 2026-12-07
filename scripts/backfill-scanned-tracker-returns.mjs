// Marks Document Tracker entries as returned when their document already has a scanned copy.
// Audit only by default; pass --apply to write. Run: node --env-file=.env.local scripts/backfill-scanned-tracker-returns.mjs [--apply]
import { existsSync, readFileSync } from "node:fs";
import { google } from "googleapis";

const APPLY = process.argv.includes("--apply");
const spreadsheetId = process.env.GOOGLE_SHEET_ID_DATABASE;
if (!spreadsheetId) throw new Error("Missing GOOGLE_SHEET_ID_DATABASE.");
function credentials() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  if (raw) { if (raw.trim().startsWith("-----BEGIN")) return { email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL, key: raw.replace(/\n/g, "\n") }; const parsed = JSON.parse(raw); return { email: parsed.client_email, key: parsed.private_key.replace(/\n/g, "\n") }; }
  const keyFile = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;
  if (keyFile && existsSync(keyFile)) { const file = readFileSync(keyFile, "utf8").trim(); if (file.startsWith("-----BEGIN")) return { email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL, key: file }; const parsed = JSON.parse(file); return { email: parsed.client_email, key: parsed.private_key.replace(/\n/g, "\n") }; }
  if (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_PRIVATE_KEY) return { email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL, key: process.env.GOOGLE_PRIVATE_KEY.replace(/\n/g, "\n") };
  throw new Error("Configure service-account credentials before running the backfill.");
}

const auth = new google.auth.JWT({ ...credentials(), scopes: ["https://www.googleapis.com/auth/spreadsheets", "https://www.googleapis.com/auth/drive.readonly"] });
const sheets = google.sheets({ version: "v4", auth });
const drive = google.drive({ version: "v3", auth });
const read = async (range) => (await sheets.spreadsheets.values.get({ spreadsheetId, range })).data.values ?? [];
const cell = (row, i) => String(row[i] ?? "").trim();

const [handovers, receipts, serviceRows, salesRows, users] = await Promise.all([
  read("DocumentHandover!A2:X"), read("DeliveryReceipts!A2:AD"), read("ServiceInvoices!A2:T"), read("SalesInvoices!A2:T"), read("Users!A2:C"),
]);
const userNames = new Map(users.map((row) => [cell(row, 0), cell(row, 2)]));

function metaScan(row) {
  try { const m = JSON.parse(cell(row, 19) || "{}"); return { link: String(m.scannedFileLink ?? "").trim(), by: String(m.scannedBy ?? "").trim(), at: String(m.scannedAt ?? "").trim() }; } catch { return { link: "", by: "", at: "" }; }
}
async function legacyScan(link) {
  const id = link.match(/\/d\/([a-zA-Z0-9_-]+)/)?.[1] ?? link.match(/[?&]id=([a-zA-Z0-9_-]+)/)?.[1];
  if (!id) return false;
  try { const f = await drive.files.get({ fileId: id, fields: "name,trashed", supportsAllDrives: true }); return !f.data.trashed && String(f.data.name).startsWith("SI-SCANNED_"); } catch { return false; }
}
// documentType -> number -> scan { link, by, at } for documents that have a scan
const scans = { delivery_receipt: new Map(), service_invoice: new Map(), sales_invoice: new Map() };
for (const row of receipts) if (cell(row, 27)) scans.delivery_receipt.set(cell(row, 0), { by: cell(row, 29), at: cell(row, 28) });
const invoiceRows = { service_invoice: serviceRows, sales_invoice: salesRows };
const legacyCandidates = [];
for (const [type, rows] of Object.entries(invoiceRows)) {
  for (const row of rows) {
    const no = cell(row, 0); if (!no || cell(row, 8) === "deleted") continue;
    const m = metaScan(row);
    if (m.link) scans[type].set(no, { by: m.by, at: m.at });
    else if (cell(row, 9)) legacyCandidates.push({ type, no, link: cell(row, 9) });
  }
}

const open = handovers.map((row, i) => ({ row, rowNumber: i + 2, status: cell(row, 9).toLowerCase(), type: cell(row, 1), no: cell(row, 2) }))
  .filter((e) => ["handed_over", "received_by_after_sales"].includes(e.status) && scans[e.type]);
const openKeys = new Set(open.map((e) => `${e.type}|${e.no}`));
for (const c of legacyCandidates) if (openKeys.has(`${c.type}|${c.no}`) && !scans[c.type].has(c.no) && await legacyScan(c.link)) scans[c.type].set(c.no, { by: "", at: "" });

const fixes = open.filter((e) => scans[e.type].has(e.no)).map((e) => {
  const scan = scans[e.type].get(e.no);
  const byId = scan.by && userNames.has(scan.by) ? scan.by : "system";
  const stamp = [byId, byId === "system" ? "System (scan backfill)" : userNames.get(byId), scan.at || new Date().toISOString()];
  return { ...e, stamp };
});

console.log(JSON.stringify({ mode: APPLY ? "apply" : "audit-only", count: fixes.length, entries: fixes.map((e) => ({ row: e.rowNumber, type: e.type, number: e.no, from: e.status, returnedBy: e.stamp[1], at: e.stamp[2] })) }, null, 2));
if (!APPLY || !fixes.length) process.exit(0);

await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "USER_ENTERED", data: fixes.flatMap((e) => [
  { range: `DocumentHandover!J${e.rowNumber}`, values: [["returned"]] },
  ...(e.status === "handed_over" ? [{ range: `DocumentHandover!P${e.rowNumber}:R${e.rowNumber}`, values: [e.stamp] }] : []),
  { range: `DocumentHandover!S${e.rowNumber}:U${e.rowNumber}`, values: [e.stamp] },
]) } });
console.log(JSON.stringify({ ok: true, updated: fixes.length }));
