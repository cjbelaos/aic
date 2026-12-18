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

/** seed: fills the row map from the copy (database workbook only). Writes to the staging database, not to Sheets. */
async function seed() {
  header('seed row map from the copy');
  const io = sheetsIO();
  let first = true, matched = 0, unmatched = 0;
  const odd = [];
  for (const { tab } of registry.mirrorTabs()) {
    if (!first) await sleep(PACE);
    first = false;
    const r = await reconcile.seedRowMap(tab, io);
    matched += r.matched; unmatched += r.unmatched;
    if (r.unmatched) odd.push(`${tab}: matched ${r.matched}, unmatched ${r.unmatched}`);
  }
  console.log(odd.join('\n') || 'every record matched');
  console.log(JSON.stringify({ matched, unmatched }));
}

/** write: reconcile every tab (this writes to the COPY), then a second dry pass must show nothing left except known extras. */
async function write() {
  header('reconcile: writes the differences to the copy');
  const first = await reconcile.reconcileAll(sheetsIO(), PACE);
  const totals = { tabs: 0, fixedTabs: 0, missing: 0, changed: 0, extra: 0, moved: 0, errors: 0 };
  for (const [tab, r] of Object.entries(first)) {
    totals.tabs++; if (r.fixed) totals.fixedTabs++;
    totals.missing += r.missing; totals.changed += r.changed; totals.extra += r.extra; totals.moved += r.moved; if (r.error) totals.errors++;
    if (!r.fixed || r.missing || r.changed || r.extra || r.moved || r.error) console.log(`${tab}: ${JSON.stringify({ compared: r.compared, missing: r.missing, changed: r.changed, extra: r.extra, moved: r.moved, fixed: r.fixed, error: r.error?.slice(0, 120) })}`);
  }
  console.log('first pass', JSON.stringify(totals));
  header('second pass (dry): what is still different');
  const second = await reconcile.reconcileAll(sheetsIO(), PACE, { dryRun: true });
  const left = Object.entries(second).filter(([, r]) => r.missing || r.changed || r.extra || r.moved || r.error);
  for (const [tab, r] of left) console.log(`${tab}: ${JSON.stringify({ missing: r.missing, changed: r.changed, extra: r.extra, moved: r.moved, error: r.error?.slice(0, 120) })}`);
  console.log(left.length ? `${left.length} tab(s) still differ` : 'zero differences');
}

/** extras <tab>: the rows on the copy that match no database record (read only): row numbers, key and date-like cells. */
async function extras() {
  const tab = process.argv[3];
  header(`extra rows in ${tab}`);
  const def = SHEET_COLUMNS[tab];
  const sheet = await sheetsIO().readTab(COPIES.database, tab);
  const rendered = await renderAll(tab);
  const placed = new Map((await db.dbQuery('select key, row_number from aic.mirror_rows where tab = $1', [tab])).map((r) => [r.key, Number(r.row_number)]));
  const { extraRows } = reconcile.matchSheet(tab, sheet, rendered, placed);
  console.log(`${extraRows.length} extra rows; sheet has ${sheet.length - 1} rows, database ${rendered.length}`);
  const keyCol = Math.max(0, reconcile.keyIndexOf(tab));
  const show = def.headers.map((h, i) => ({ h, i })).filter(({ h }) => /^(date|created|updated|status|drnumber|deliveryreceiptid|itemno|movement|type|reason)/i.test(h)).slice(0, 5);
  console.log(`key=${def.headers[keyCol]}; columns shown: ${show.map((c) => c.h).join(', ')}`);
  const refs = {};
  for (const row of extraRows) {
    const cells = sheet[row - 1] ?? [];
    const sig = show.map((c) => String(cells[c.i] ?? '').slice(0, 25)).join(' | ');
    refs[row] = `${String(cells[keyCol] ?? '').slice(0, 30)} :: ${sig}`;
  }
  const rows = extraRows.slice().sort((a, b) => a - b);
  console.log(`rows ${rows[0]}..${rows.at(-1)}${rows.length > 1 && rows.at(-1) - rows[0] + 1 === rows.length ? ' (one contiguous block)' : ''}`);
  for (const row of rows.slice(0, 6)) console.log(`  row ${row}: ${refs[row]}`);
  if (rows.length > 6) console.log(`  ... last row ${rows.at(-1)}: ${refs[rows.at(-1)]}`);
}

/**
 * staged: creates, edits and deletes test records (Vehicles, keys zz-rehearsal-*), runs mirror cycles against the copy and checks
 * the Sheet (values AND cell types), then queues one real service invoice, sales order and proforma (without editing them) so the
 * three tracker writers run against the tracker copies. Test records are removed in a finally.
 */
async function staged() {
  header('staged changes');
  const worker = h.load('src/lib/mirror/worker.ts');
  const client = await gs.getSheetsClient();
  const TAB = 'Vehicles', P = 'zz-rehearsal-';
  const headers = SHEET_COLUMNS[TAB].headers;
  const col = (name) => headers.indexOf(name);
  const read = async () => (await client.spreadsheets.values.get({ spreadsheetId: COPIES.database, range: `'${TAB}'`, valueRenderOption: 'UNFORMATTED_VALUE' })).data.values ?? [];
  const find = async (key) => { const g = await read(); const i = g.findIndex((r, n) => n > 0 && r[0] === key); return i < 0 ? null : { row: i + 1, cells: g[i] }; };
  const write = (sql, params) => db.inTransaction('rehearsal', () => db.txQuery(sql, params));
  const queued = async () => (await db.dbQuery('select tab, count(*)::int as n from aic.mirror_dirty group by tab order by tab')).map((r) => `${r.tab}=${r.n}`).join(', ') || 'empty';
  const ok = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) process.exitCode = 1; };
  const cleanup = async () => { await write('delete from aic.vehicles where vehicle_id like $1', [`${P}%`]); };

  // the import queue is cleared on purpose: a re-import queues every record (see the cutover notes)
  console.log('queue before:', await queued());
  await write('delete from aic.mirror_dirty');
  try {
    await cleanup(); await worker.runMirrorCycle({ tabs: [TAB], force: true });
    const base = (await read()).length;

    // 1. three records: appended, with typed cells
    for (const n of [1, 2, 3]) {
      await write('insert into aic.vehicles (vehicle_id, make_model, license_plate, year, current_mileage, last_pms_date, status) values ($1, $2, $3, $4, $5, $6, $7)',
        [`${P}${n}`, `Test model ${n}`, `ZZ ${n}00`, 2020 + n, 1000.5 * n, `2026-12-0${n}`, 'Active']);
    }
    let report = await worker.runMirrorCycle({ tabs: [TAB], force: true });
    ok(report.tabs[TAB]?.appended === 3, `three records appended (${JSON.stringify(report.tabs[TAB])})`);
    const one = await find(`${P}1`);
    ok(one && typeof one.cells[col('Year')] === 'number' && typeof one.cells[col('Current Mileage')] === 'number', 'Year and Current Mileage are stored as numbers');
    ok(one && typeof one.cells[col('Last PMS Date')] === 'number', `Last PMS Date is stored as a date (serial number), got ${typeof one?.cells[col('Last PMS Date')]}`);

    // 2. edit one, delete the first: rows below move up
    await write('update aic.vehicles set current_mileage = $2 where vehicle_id = $1', [`${P}2`, 4242.25]);
    await write('delete from aic.vehicles where vehicle_id = $1', [`${P}1`]);
    report = await worker.runMirrorCycle({ tabs: [TAB], force: true });
    ok(report.tabs[TAB]?.updated === 1 && report.tabs[TAB]?.deleted === 1, `one update and one delete (${JSON.stringify(report.tabs[TAB])})`);
    ok((await find(`${P}1`)) === null, 'the deleted record is gone from the Sheet');
    const two = await find(`${P}2`), three = await find(`${P}3`);
    ok(two && two.cells[col('Current Mileage')] === 4242.25, 'the edit reached the Sheet as a number');
    ok(two && three && three.row === two.row + 1 && two.row === base + 1, `rows moved up after the delete (rows ${two?.row}, ${three?.row}; sheet had ${base} rows)`);
    const reconciled = await reconcile.reconcileTab(TAB, sheetsIO(), { dryRun: true });
    ok(!reconciled.missing && !reconciled.extra && !reconciled.changed && !reconciled.moved, `a dry reconcile of the tab shows zero differences (${JSON.stringify({ m: reconciled.missing, e: reconciled.extra, c: reconciled.changed, mv: reconciled.moved })})`);
    const mapped = await db.dbQuery('select key, row_number from aic.mirror_rows where tab = $1 and key like $2 order by row_number', [TAB, `${P}%`]);
    ok(mapped.length === 2 && mapped[0].key === `${P}2` && mapped[0].row_number === two.row, 'the row map agrees with the Sheet');

    // 3. the trackers: touch one real document of each kind (staging database only), run the cycle
    const si = (await db.dbQuery('select invoice_no as k from aic.service_invoices order by created_at desc nulls last limit 1'))[0]?.k;
    const so = (await db.dbQuery('select sales_order_id as k from aic.sales_orders order by created_at desc nulls last limit 1'))[0]?.k;
    const pf = (await db.dbQuery('select id as k from aic.proforma_invoices order by created_at desc nulls last limit 1'))[0]?.k;
    // queue the three documents the way the trigger does, without editing the records (an edit would re-stamp them in the audit columns)
    for (const [tab, key] of [['ServiceInvoices', si], ['SalesOrders', so], ['ProformaInvoices', pf], ['Tracker:ServiceInvoices', si], ['Tracker:SalesOrders', so], ['Tracker:ProformaInvoices', pf]]) {
      await write('insert into aic.mirror_dirty (tab, key, changed_at) values ($1, $2, clock_timestamp()) on conflict (tab, key) do update set changed_at = clock_timestamp()', [tab, String(key)]);
    }
    console.log('queue after queueing the documents:', await queued());
    const trackerTabs = ['Tracker:ServiceInvoices', 'Tracker:SalesOrders', 'Tracker:ProformaInvoices'];
    report = await worker.runMirrorCycle({ tabs: [...trackerTabs, 'ServiceInvoices', 'SalesOrders', 'ProformaInvoices'], force: true });
    for (const [tab, r] of Object.entries(report.tabs)) console.log(`${tab}: ${JSON.stringify({ updated: r.updated, appended: r.appended, deleted: r.deleted, deferred: r.deferred, error: r.error?.slice(0, 200) })}`);
    const left = await queued();
    console.log('queue after the cycle:', left);
    ok(!/Tracker:/.test(left) && !report.partial, 'the tracker queues were cleared');
  } finally {
    await cleanup();
    const report = await worker.runMirrorCycle({ tabs: [TAB], force: true });
    const gone = (await read()).filter((r) => String(r[0]).startsWith(P)).length === 0;
    ok(gone, `test records removed from the database and the Sheet (${JSON.stringify(report.tabs[TAB])})`);
  }
}

/** proforma <PFI number>: per column, does the tracker copy's row equal what the database projects? (read only; shows no values except lengths) */
async function proforma() {
  const number = process.argv[3];
  header(`proforma ${number}`);
  const { readProformas } = h.load('src/lib/proforma/repository.ts');
  const { readProformaSource } = h.load('src/lib/proforma/tracker.ts');
  const invoice = (await readProformas()).find((p) => p.sourceInvoiceNo === number);
  if (!invoice) return console.log('not in the database');
  const { rows } = await readProformaSource();
  const matches = rows.filter((row) => row[2] === number);
  console.log(`rows on the tracker copy with this number: ${matches.length}`);
  if (!matches.length) return;
  const date = Math.round((Date.parse(`${invoice.date}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000);
  const values = [invoice.trNo || invoice.salesOrderNo, date, invoice.sourceInvoiceNo, invoice.companyName, '', '', invoice.items.map((i) => i.productName).join('\n'), invoice.totalAmount];
  for (const i of [0, 1, 2, 3, 6, 7]) {
    const a = String(matches[0][i] ?? ''), b = String(values[i] ?? '');
    console.log(`col ${i}: ${a === b ? 'same' : 'DIFFERENT'} (tracker ${typeof matches[0][i]} len ${a.length}, database ${typeof values[i]} len ${b.length})`);
  }
  console.log(`importIssue=${JSON.stringify(invoice.importIssue)} status=${invoice.status}`);
}

/** proformas: for every proforma, would the mirror be allowed to write its tracker row? Counts only. */
async function proformas() {
  header('proforma tracker rows against the database (read only)');
  const { readProformas } = h.load('src/lib/proforma/repository.ts');
  const { readProformaSource } = h.load('src/lib/proforma/tracker.ts');
  const all = await readProformas();
  const { rows } = await readProformaSource();
  const tally = { invoices: all.length, notOnTracker: 0, identical: 0, blockedColumns: {} };
  for (const invoice of all) {
    if (!invoice.invoiceNo || !invoice.sourceInvoiceNo || invoice.importIssue.includes('LEGACY')) continue;
    const match = rows.find((row) => row[2] === invoice.sourceInvoiceNo);
    if (!match) { tally.notOnTracker++; continue; }
    const date = Math.round((Date.parse(`${invoice.date}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000);
    const values = [invoice.trNo || invoice.salesOrderNo, date, invoice.sourceInvoiceNo, invoice.companyName, '', '', invoice.items.map((i) => i.productName).join('\n'), invoice.totalAmount];
    const differing = [0, 1, 2, 3, 6, 7].filter((i) => String(match[i] ?? '') !== String(values[i]));
    if (!differing.length) tally.identical++; else for (const i of differing) tally.blockedColumns[i] = (tally.blockedColumns[i] ?? 0) + 1;
  }
  console.log(JSON.stringify(tally));
}

/** force <tab...>: reconcile the named tabs of the COPY with force (deletes extra rows beyond the usual limit). */
async function force() {
  const tabs = process.argv.slice(3);
  header(`force reconcile of ${tabs.join(', ')} (the copy)`);
  for (const tab of tabs) {
    assert.ok(registry.mirrorTabs().some((t) => t.tab === tab), `${tab} is not a mirrored tab`);
    const r = await reconcile.reconcileTab(tab, sheetsIO(), { force: true });
    console.log(`${tab}: ${JSON.stringify({ compared: r.compared, missing: r.missing, changed: r.changed, extra: r.extra, fixed: r.fixed, error: r.error?.slice(0, 100) })}`);
    await sleep(PACE);
  }
}

const phases = { preflight, dry, explain, types, seed, write, extras, staged, proforma, proformas, force };
(async () => {
  const phase = process.argv[2];
  if (!phases[phase]) { console.error(`Usage: rehearse.cjs <${Object.keys(phases).join('|')}>`); process.exitCode = 2; return; }
  try { await phases[phase](); } finally { await closePool(); }
})().catch((error) => { console.error('FAILED:', error && error.message); process.exitCode = 1; });
