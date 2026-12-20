/* eslint-disable @typescript-eslint/no-require-imports -- One-off cutover tool, loads app code through the test harness. */
// Cutover step: fills the Sheets mirror's row map from the LIVE workbooks and clears the queue the import left.
//
//   node --env-file=C:/Users/chris/aic/.env.local scripts/mirror/seed-live.cjs            (seed, then clear the queue)
//   node --env-file=C:/Users/chris/aic/.env.local scripts/mirror/seed-live.cjs --check    (only count; changes nothing)
//
// Run from C:/Users/chris/aic (the key file path in .env.local is relative to it).
// Safety: Google Sheets are only READ. DATA_BACKEND=postgres arms the write guard and MIRROR_SPREADSHEET_IDS is
// emptied, so any write to a Sheet is refused; the script proves that before it reads anything. It writes only
// to the aic database (the row map, and the mirror_dirty queue when seeding).
const path = require('node:path');
const assert = require('node:assert/strict');

const check = process.argv.includes('--check');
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
process.env.DATA_BACKEND = 'postgres'; // arms the Sheets write guard before app code loads
process.env.MIRROR_SPREADSHEET_IDS = ''; // nothing may be written, not even inside the mirror window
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
const db = h.load('src/lib/db/postgres.ts');
const gs = h.load('src/lib/googleSheets.ts');
const registry = h.load('src/lib/mirror/registry.ts');
const reconcile = h.load('src/lib/mirror/reconcile.ts');
const { sheetsIO } = h.load('src/lib/mirror/io.ts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PACE = 1100; // stays under the Sheets read quota

async function main() {
  // 1. the guard must refuse every write, including inside the mirror window
  const client = await gs.getSheetsClient();
  for (const call of [
    () => client.spreadsheets.values.update({ spreadsheetId: process.env.GOOGLE_SHEET_ID_DATABASE, range: 'A1', valueInputOption: 'RAW', requestBody: { values: [['x']] } }),
    () => gs.withMirrorWrites(() => client.spreadsheets.values.update({ spreadsheetId: process.env.GOOGLE_SHEET_ID_DATABASE, range: 'A1', valueInputOption: 'RAW', requestBody: { values: [['x']] } })),
  ]) {
    let message = '';
    try { await call(); } catch (error) { message = String(error.message); }
    assert.match(message, /turned off/, `the write guard did not refuse a write (${message.slice(0, 80)})`);
  }
  console.log('ok   the write guard refuses every Sheets write');

  const before = (await db.dbQuery('select (select count(*)::int from aic.mirror_rows) rows, (select count(*)::int from aic.mirror_dirty) dirty'))[0];
  console.log(`row map entries: ${before.rows}; queued changes: ${before.dirty}`);
  if (check) { await closePool(); return; }

  // 2. seed from the live Sheets (reads only)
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

  // 3. the import queued every record; the Sheets already hold them, so clear the queue on purpose
  const cleared = await db.dbQuery('delete from aic.mirror_dirty returning 1');
  console.log(`cleared ${cleared.length} queued changes`);
  const after = (await db.dbQuery('select (select count(*)::int from aic.mirror_rows) rows, (select count(*)::int from aic.mirror_dirty) dirty'))[0];
  console.log(`row map entries: ${after.rows}; queued changes: ${after.dirty}`);
  await closePool();
}

main().catch(async (error) => { console.error(error); await closePool().catch(() => {}); process.exitCode = 1; });
