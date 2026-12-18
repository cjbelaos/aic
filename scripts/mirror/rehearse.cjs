/* eslint-disable @typescript-eslint/no-require-imports -- Rehearsal script: loads app TypeScript through the test harness. */
// Rehearsal of the Sheets mirror on COPIES of the live workbooks (plan 2026-12-18-sheets-mirror Task 9).
//
//   node --env-file=C:/Users/chris/aic/.env.local scripts/mirror/rehearse.cjs <phase>
//
// Phases (run in this order; each prints counts only, never cell values):
//   preflight  safety checks, nothing is written anywhere
//   dry        compares the database with the copies, writes nothing
//   seed       fills the row map from the copies (database only)
//   write      reconcile: writes the differences to the copies, then a second pass must show zero
//   staged     creates, edits and deletes test records, runs one mirror cycle, checks the copies
//   types      reads cells back unformatted: numbers and dates must not be stored as text
//
// Safety: the three IDs below are copies Chris made. Every workbook variable is pointed at them, and the
// script stops if any of them equals a live ID. The write guard (DATA_BACKEND=postgres) is switched on
// before any app code loads, and `preflight` proves it refuses a write to an unknown spreadsheet.
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const COPIES = {
  database: '1tNYZURMIGkuQv0Zce8tsFWCpqxZrgT102C-to8KF8E4',
  salesOrder: '1TxG4G8QI5VYwoKXQxtFizrzyRn89e-mXlp_T9UukrxQ',
  invoice: '1r6Q8GBMcvtWk0aNT6a6zu78_gthdr_ZZQLcHpFfPq1g',
};
// IDs that are live: what the environment held before this script changed it, and what the source code falls back to.
const LIVE = new Set([
  process.env.GOOGLE_SHEET_ID_DATABASE, process.env.SALES_ORDER_DESTINATION_SPREADSHEET_ID,
  process.env.SERVICE_INVOICE_DIRECTORY_SPREADSHEET_ID, process.env.SERVICE_INVOICE_TRACKER_SPREADSHEET_ID,
  process.env.PROFORMA_TRACKER_SPREADSHEET_ID, process.env.PROFORMA_SOURCE_SPREADSHEET_ID,
  '1izCz-qWLqLhAxOeUtn8qp11iLpdxRn3qnhxumutB43A', '14G57IKQ73FCxjZyba216vZlsbsqPYsgPGsjVKzcyzwY',
].filter(Boolean));

const root = path.resolve(__dirname, '../..');
const mainRepo = path.resolve(root, '../..'); // the key file path in .env.local is relative to the main checkout
const url = process.env.TEST_DATABASE_URL || process.env.STAGING_APP_DATABASE_URL;
if (!url) { console.error('STAGING_APP_DATABASE_URL is not set.'); process.exit(2); }
if (!/yxevopwnqrbxoekclbda/.test(url)) { console.error('The database URL is not the staging project; refusing.'); process.exit(2); }

for (const id of Object.values(COPIES)) assert.ok(!LIVE.has(id), 'A copy ID equals a live ID; refusing to run.');
if (process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE && !path.isAbsolute(process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE)) {
  process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE = path.resolve(mainRepo, process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE);
}
process.env.DATABASE_URL = url;
process.env.DATA_BACKEND = 'postgres'; // switches the write guard on (protectLiveSheets)
delete process.env.ACCESS_ALLOWED_USER_IDS;
Object.assign(process.env, {
  GOOGLE_SHEET_ID_DATABASE: COPIES.database,
  SALES_ORDER_DESTINATION_SPREADSHEET_ID: COPIES.salesOrder,
  SERVICE_INVOICE_DIRECTORY_SPREADSHEET_ID: COPIES.salesOrder,
  SERVICE_INVOICE_TRACKER_SPREADSHEET_ID: COPIES.invoice,
  PROFORMA_TRACKER_SPREADSHEET_ID: COPIES.invoice,
  PROFORMA_SOURCE_SPREADSHEET_ID: COPIES.invoice,
  MIRROR_SPREADSHEET_IDS: Object.values(COPIES).join(','),
});
for (const name of ['GOOGLE_SHEET_ID_DATABASE', 'SALES_ORDER_DESTINATION_SPREADSHEET_ID', 'SERVICE_INVOICE_DIRECTORY_SPREADSHEET_ID',
  'SERVICE_INVOICE_TRACKER_SPREADSHEET_ID', 'PROFORMA_TRACKER_SPREADSHEET_ID', 'PROFORMA_SOURCE_SPREADSHEET_ID']) {
  assert.ok(Object.values(COPIES).includes(process.env[name]) && !LIVE.has(process.env[name]), `${name} is not a copy`);
}
for (const id of process.env.MIRROR_SPREADSHEET_IDS.split(',')) assert.ok(!LIVE.has(id) && Object.values(COPIES).includes(id), 'MIRROR_SPREADSHEET_IDS holds a non-copy');

const { createHarness, closePool } = require(path.join(root, 'scripts/lib/ts-harness.cjs'));
process.chdir(root);
const h = createHarness({}, { allowGoogle: true });
const db = h.load('src/lib/db/postgres.ts');
const gs = h.load('src/lib/googleSheets.ts');
const registry = h.load('src/lib/mirror/registry.ts');
const { renderAll } = h.load('src/lib/mirror/render.ts');
const reconcile = h.load('src/lib/mirror/reconcile.ts');
const { sheetsIO } = h.load('src/lib/mirror/io.ts');
const { SHEET_COLUMNS } = h.load('src/lib/db/sheetColumns.generated.ts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PACE = 1100;
const header = (t) => console.log(`\n== ${t}`);
const trim = (cells, width, skip) => { const out = []; for (let i = 0; i < width; i++) out.push(skip.has(i) ? '' : String(cells?.[i] ?? '')); while (out.length && out[out.length - 1] === '') out.pop(); return out; };

async function preflight() {
  header('preflight');
  // 1. the guard is armed: a write to an unknown spreadsheet must be refused by our code, not by Google
  const client = await gs.getSheetsClient();
  for (const [label, call] of [
    ['values.update outside the window', () => client.spreadsheets.values.update({ spreadsheetId: 'guard-probe', range: 'A1', valueInputOption: 'RAW', requestBody: { values: [['x']] } })],
    ['batchUpdate outside the window', () => client.spreadsheets.batchUpdate({ spreadsheetId: COPIES.database, requestBody: { requests: [] } })],
    ['values.update on an unknown ID inside the window', () => gs.withMirrorWrites(() => client.spreadsheets.values.update({ spreadsheetId: 'guard-probe', range: 'A1', valueInputOption: 'RAW', requestBody: { values: [['x']] } }))],
  ]) {
    let message = '';
    try { await call(); } catch (error) { message = String(error.message); }
    assert.match(message, /turned off on the test site/, `guard did not refuse: ${label} (${message.slice(0, 80)})`);
    console.log(`ok   guard refuses ${label}`);
  }
  // 2. what each copy holds against what the registry expects
  const read = async (id) => (await client.spreadsheets.get({ spreadsheetId: id, fields: 'properties.title,sheets.properties(title,sheetId)' })).data;
  const database = await read(COPIES.database);
  const have = new Set(database.sheets.map((s) => s.properties.title));
  const tabs = registry.mirrorTabs();
  const missing = tabs.filter((t) => !have.has(t.tab)).map((t) => t.tab);
  console.log(`database copy "${database.properties.title}": ${have.size} tabs; mirrored tabs ${tabs.length}; missing in the copy: ${missing.length ? missing.join(', ') : 'none'}`);
  const salesOrder = await read(COPIES.salesOrder);
  const invoice = await read(COPIES.invoice);
  console.log(`sales order copy "${salesOrder.properties.title}": ${salesOrder.sheets.length} tabs; invoice copy "${invoice.properties.title}": ${invoice.sheets.length} tabs`);
  const gid = process.env.SALES_ORDER_DESTINATION_TRACKER_SHEET_ID;
  const gidTab = salesOrder.sheets.find((s) => String(s.properties.sheetId) === String(gid));
  console.log(`SALES_ORDER_DESTINATION_TRACKER_SHEET_ID is a tab of the sales order copy: ${gidTab ? 'yes' : 'NO'}`);
  // 3. the queue the import left behind
  const queue = await db.dbQuery('select tab, count(*)::int as n from aic.mirror_dirty group by tab order by n desc');
  console.log(`mirror_dirty: ${queue.length ? queue.map((r) => `${r.tab}=${r.n}`).join(', ') : 'empty'}`);
  const state = await db.dbQuery('select count(*)::int as n from aic.mirror_rows');
  console.log(`mirror_rows entries: ${state[0].n}`);
}

/** Compares the database with the copy tab by tab; counts only. Writes nothing (also not to the row map). */
async function dry() {
  header('dry run (nothing is written)');
  const io = sheetsIO();
  const totals = { tabs: 0, clean: 0, missing: 0, extra: 0, changed: 0 };
  const out = [];
  for (const { tab, protectedColumns } of registry.mirrorTabs()) {
    if (totals.tabs) await sleep(PACE);
    totals.tabs++;
    const def = SHEET_COLUMNS[tab];
    const width = def.headers.length;
    const skip = new Set(protectedColumns);
    let sheet;
    try { sheet = await io.readTab(COPIES.database, tab); } catch (error) { out.push({ tab, error: String(error.message).slice(0, 100) }); continue; }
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
}

/** explain <tab> <header>: shows the SHAPE of the first differing cells (letters and digits masked), not the values. */
async function explain() {
  const [, , , tab, headerName] = process.argv;
  header(`explain ${tab} / ${headerName}`);
  const def = SHEET_COLUMNS[tab];
  const col = def.headers.indexOf(headerName);
  assert.ok(col >= 0, 'unknown header');
  const sheet = await sheetsIO().readTab(COPIES.database, tab);
  const rendered = await renderAll(tab);
  const { rows } = reconcile.matchSheet(tab, sheet, rendered, new Map());
  const mask = (s) => s.replace(/[A-Za-z]/g, 'a').replace(/[0-9]/g, '9');
  const view = (s) => JSON.stringify(s.length <= 6 ? s : mask(s.length > 90 ? `${s.slice(0, 90)}…` : s));
  let shown = 0, same = 0, differ = 0, onlyWhitespace = 0, sameMasked = 0, jsonEqual = 0, jsonDiffer = 0;
  const parse = (t) => { try { return JSON.parse(t); } catch { return undefined; } };
  for (const record of rendered) {
    const row = rows.get(record.key);
    if (row === undefined) continue;
    const a = String(sheet[row - 1]?.[col] ?? ''), b = String(record.values[col] ?? '');
    if (a === b) { same++; continue; }
    differ++;
    if (a.replace(/\s+/g, '') === b.replace(/\s+/g, '')) onlyWhitespace++;
    if (mask(a) === mask(b)) sameMasked++;
    const ja = parse(a), jb = parse(b);
    if (ja !== undefined && jb !== undefined) { try { assert.deepStrictEqual(ja, jb); jsonEqual++; } catch { jsonDiffer++; if (jsonDiffer <= 2) console.log(`  json differs: sheet keys ${Object.keys(ja ?? {}).join(',').slice(0, 80)} | db keys ${Object.keys(jb ?? {}).join(',').slice(0, 80)}`); } }
    if (shown < 3) { shown++; console.log(`sheet(${a.length}) ${view(a)}\n  db(${b.length}) ${view(b)}`); }
  }
  console.log(JSON.stringify({ same, differ, differOnlyInWhitespace: onlyWhitespace, differOnlyInLettersAndDigits: sameMasked, jsonSemanticallyEqual: jsonEqual, jsonSemanticallyDifferent: jsonDiffer }));
}

/** types: for each numeric/integer/boolean/date column, how the copy stores its cells (number, text or boolean). Read only. */
async function types() {
  header('cell types in the copy (unformatted read)');
  const client = await gs.getSheetsClient();
  let n = 0;
  const summary = [];
  for (const { tab } of registry.mirrorTabs()) {
    const def = SHEET_COLUMNS[tab];
    const typed = def.headers.map((h, i) => ({ h, i, type: def.targets[h]?.type })).filter((c) => ['numeric', 'integer', 'boolean', 'date'].includes(c.type));
    if (!typed.length) continue;
    if (n++) await sleep(PACE);
    let values;
    try { values = (await client.spreadsheets.values.get({ spreadsheetId: COPIES.database, range: `'${tab.replace(/'/g, "''")}'`, valueRenderOption: 'UNFORMATTED_VALUE' })).data.values ?? []; } catch { continue; }
    for (const c of typed) {
      const seen = { number: 0, string: 0, boolean: 0 };
      for (const row of values.slice(1)) { const v = row[c.i]; if (v === undefined || v === '') continue; seen[typeof v] = (seen[typeof v] ?? 0) + 1; }
      if (seen.number + seen.string + seen.boolean) summary.push(`${tab}.${c.h} [${c.type}] number=${seen.number} text=${seen.string} bool=${seen.boolean}`);
    }
  }
  console.log(summary.join('\n'));
}

const phases = { preflight, dry, explain, types };
(async () => {
  const phase = process.argv[2];
  if (!phases[phase]) { console.error(`Usage: rehearse.cjs <${Object.keys(phases).join('|')}>`); process.exitCode = 2; return; }
  try { await phases[phase](); } finally { await closePool(); }
})().catch((error) => { console.error('FAILED:', error && error.message); process.exitCode = 1; });
