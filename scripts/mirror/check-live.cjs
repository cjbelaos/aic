/* eslint-disable @typescript-eslint/no-require-imports -- One-off cutover tool, loads app code through the test harness. */
// Cutover step: compares the database with the LIVE Sheets, tab by tab, and prints counts. Writes nothing anywhere.
//
//   node --env-file=C:/Users/chris/aic/.env.local .worktrees/migration/scripts/mirror/check-live.cjs   (run from C:/Users/chris/aic)
//
// Same read-only setup as seed-live.cjs: the write guard is armed and MIRROR_SPREADSHEET_IDS is empty, so a
// Sheets write is refused (proved first). The database is only read. Output: tab names and counts, no cell values.
const path = require('node:path');
const assert = require('node:assert/strict');

const url = process.env.STAGING_APP_DATABASE_URL;
if (!url || !/yxevopwnqrbxoekclbda/.test(url)) { console.error('STAGING_APP_DATABASE_URL must point at the aic project.'); process.exit(2); }
const root = path.resolve(__dirname, '../..');
const mainRepo = path.resolve(root, '../..');
if (process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE && !path.isAbsolute(process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE)) {
  process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE = path.resolve(mainRepo, process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE);
}
const INVOICE = '1izCz-qWLqLhAxOeUtn8qp11iLpdxRn3qnhxumutB43A';
const SALES_ORDER = '14G57IKQ73FCxjZyba216vZlsbsqPYsgPGsjVKzcyzwY';
assert.ok(process.env.GOOGLE_SHEET_ID_DATABASE, 'GOOGLE_SHEET_ID_DATABASE is not set');
process.env.DATABASE_URL = url;
process.env.DATA_BACKEND = 'postgres';
process.env.MIRROR_SPREADSHEET_IDS = '';
delete process.env.ACCESS_ALLOWED_USER_IDS;
Object.assign(process.env, {
  SALES_ORDER_DESTINATION_SPREADSHEET_ID: SALES_ORDER,
  SERVICE_INVOICE_DIRECTORY_SPREADSHEET_ID: SALES_ORDER,
  SERVICE_INVOICE_TRACKER_SPREADSHEET_ID: INVOICE,
  PROFORMA_TRACKER_SPREADSHEET_ID: INVOICE,
  PROFORMA_SOURCE_SPREADSHEET_ID: INVOICE,
});

const { createHarness, closePool } = require(path.join(root, 'scripts/lib/ts-harness.cjs'));
process.chdir(root);
const h = createHarness({}, { allowGoogle: true });
const gs = h.load('src/lib/googleSheets.ts');
const registry = h.load('src/lib/mirror/registry.ts');
const { renderAll } = h.load('src/lib/mirror/render.ts');
const reconcile = h.load('src/lib/mirror/reconcile.ts');
const { sheetsIO } = h.load('src/lib/mirror/io.ts');
const { SHEET_COLUMNS } = h.load('src/lib/db/sheetColumns.generated.ts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PACE = 1100;
const trim = (cells, width, skip) => { const out = []; for (let i = 0; i < width; i++) out.push(skip.has(i) ? '' : String(cells?.[i] ?? '')); while (out.length && out[out.length - 1] === '') out.pop(); return out; };

async function main() {
  const client = await gs.getSheetsClient();
  let message = '';
  try { await client.spreadsheets.values.update({ spreadsheetId: process.env.GOOGLE_SHEET_ID_DATABASE, range: 'A1', valueInputOption: 'RAW', requestBody: { values: [['x']] } }); } catch (error) { message = String(error.message); }
  assert.match(message, /turned off/, 'the write guard did not refuse a write');
  console.log('ok   the write guard refuses every Sheets write');

  const io = sheetsIO();
  const totals = { tabs: 0, clean: 0, missing: 0, extra: 0, changed: 0, errors: 0 };
  const out = [];
  for (const { tab, protectedColumns, spreadsheetEnv } of registry.mirrorTabs()) {
    if (totals.tabs) await sleep(PACE);
    totals.tabs++;
    const def = SHEET_COLUMNS[tab];
    const width = def.headers.length;
    const skip = new Set(protectedColumns);
    let sheet;
    try { sheet = await io.readTab(process.env[spreadsheetEnv], tab); } catch (error) { totals.errors++; out.push({ tab, error: String(error.message).slice(0, 100) }); continue; }
    const rendered = await renderAll(tab);
    const { rows, extraRows } = reconcile.matchSheet(tab, sheet, rendered, new Map());
    let missing = 0, changed = 0;
    const byColumn = {};
    for (const record of rendered) {
      const row = rows.get(record.key);
      if (row === undefined) { missing++; continue; }
      const a = trim(sheet[row - 1], width, skip), b = trim(record.values, width, skip);
      if (reconcile.sameRow(tab, a, b)) continue;
      changed++;
      for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? '') !== (b[i] ?? '')) byColumn[def.headers[i] ?? `col${i}`] = (byColumn[def.headers[i] ?? `col${i}`] ?? 0) + 1;
    }
    totals.missing += missing; totals.extra += extraRows.length; totals.changed += changed;
    if (!missing && !extraRows.length && !changed) totals.clean++;
    else out.push({ tab, records: rendered.length, sheetRows: Math.max(0, sheet.length - 1), missing, extra: extraRows.length, changed, topColumns: Object.entries(byColumn).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([k, v]) => `${k}:${v}`).join(' ') });
  }
  for (const o of out) console.log(JSON.stringify(o));
  console.log(JSON.stringify(totals));
  await closePool();
}

main().catch(async (error) => { console.error(error); await closePool().catch(() => {}); process.exitCode = 1; });
