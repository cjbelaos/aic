/* eslint-disable @typescript-eslint/no-require-imports -- Isolated Drive, Sheets and authentication fixtures. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

function load(file, mocks = {}) {
  const fixture = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', output)((id) => (Object.hasOwn(mocks, id) ? mocks[id] : id.startsWith('@/') ? (require('./lib/sheets-mode-stubs.cjs').SHEETS_MODE_STUBS[id] ?? {}) : require(id)), fixture, fixture.exports);
  return fixture.exports;
}

const session = { userId: 'chris', fullName: 'Chris John Belaos' };

const names = load('src/lib/scannedCopyFileName.ts');
const companies = { getCompanies: async () => [{ companyId: 'C1', companyName: 'Honorable Dungca' }] };

function route(receipt, calls, { completeFails = false, columnsFail = false, allowed = true, oldScanName = 'DR-SCANNED_4030_1_scan.pdf', renameFails = false, leftovers = [] } = {}) {
  return load('src/app/api/deliveries/upload-scanned/route.ts', {
    '@/lib/scannedCopyFileName': names,
    '@/lib/scannedCopyDrive': load('src/lib/scannedCopyDrive.ts', { '@/lib/companySheets': companies, '@/lib/scannedCopyFileName': names }),
    '@/lib/auth/session': { requireAuthenticatedSession: async () => session },
    '@/lib/scanUploadAccess': { canUploadScans: async () => allowed, SCAN_UPLOAD_FORBIDDEN_MESSAGE: 'Forbidden.' },
    '@/lib/googleSheets': {
      getDriveUploadClient: async () => ({
        files: {
          create: async (req) => { calls.uploadParents = req.requestBody.parents; calls.uploadName = req.requestBody.name; calls.tags = req.requestBody.appProperties; return { data: { id: 'scan1', createdTime: '2026-12-14T02:00:00.000Z' } }; },
          list: async ({ q }) => { calls.query = q; return { data: { files: leftovers } }; },
          get: async ({ fileId }) => { calls.oldScanRead = fileId; return { data: { name: oldScanName, trashed: false } }; },
          update: async ({ fileId, requestBody }) => { if (renameFails) throw new Error('no access'); calls.trashed = { fileId, trashed: requestBody.trashed }; (calls.trashedIds ??= []).push(fileId); },
        },
        permissions: { create: async () => {} },
      }),
      findOrCreateDriveFolder: async (_drive, name, parent) => { calls.folder = { name, parent }; return `year-${name}`; },
    },
    '@/lib/companySheets': companies,
    '@/lib/documentHandoverSheets': {
      trackerWarningAfterScan: async (input) => { calls.tracker = input; calls.customer = await input.resolveCustomerName(); return undefined; },
    },
    '@/lib/deliverySheets': {
      findDeliveryReceiptForScan: async (no) => (no === receipt?.drNumber ? receipt : null),
      ensureDeliveryReceiptScanColumns: async () => {
        if (columnsFail) throw new Error('DeliveryReceipts columns AB:AD are already in use');
        calls.columnsCheckedBeforeUpload = calls.uploadParents === undefined;
      },
      recordDeliveryReceiptScan: async (row, link, actor) => { calls.recorded = { row, link, actor }; },
      completeDeliveryReceiptFromScan: async (no, row, status, actor) => {
        if (completeFails) throw new Error('Sheets offline');
        calls.completed = { no, row, status, actor };
        return true;
      },
    },
  });
}

function request(drNumber, expectedScan) {
  const form = new FormData();
  form.append('drNumber', drNumber);
  if (expectedScan !== undefined) form.append('expectedScan', expectedScan);
  form.append('file', new File(['PDF'], 'DR 4030.pdf', { type: 'application/pdf' }));
  return new Request('http://test', { method: 'POST', body: form });
}

async function main() {
  const receipt = { drNumber: 4030, rowNumber: 12, date: '2026-11-10', companyId: 'C1', status: 'printed' };

  // Saved into the year of the DR's delivery date, recorded, completed, and returned in the tracker.
  const calls = {};
  const res = await route(receipt, calls).POST(request('4030', ''));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.fileLink, 'https://drive.google.com/file/d/scan1/view');
  assert.deepEqual(calls.folder, { name: '2026', parent: '1sya8h4vz1kuvCtuhcvO7PCoB0jZ0vxlB' });
  assert.deepEqual(calls.uploadParents, ['year-2026']);
  assert.equal(calls.columnsCheckedBeforeUpload, true);
  assert.deepEqual(calls.recorded, { row: 12, link: body.fileLink, actor: 'chris' });
  assert.deepEqual(calls.completed, { no: 4030, row: 12, status: 'printed', actor: 'chris' });
  assert.equal(calls.tracker.documentType, 'delivery_receipt');
  assert.equal(calls.tracker.documentNumber, '4030');
  assert.equal(calls.tracker.actor, session);
  assert.equal(calls.customer, 'Honorable Dungca');
  // Named from the DR's DeliveryDate, number and customer; nothing to trash.
  assert.equal(calls.uploadName, 'DR-11-10-2026-4030-Honorable Dungca.pdf');
  assert.equal(body.fileName, 'DR-11-10-2026-4030-Honorable Dungca.pdf');
  assert.equal(calls.trashed, undefined);
  assert.equal(body.statusWarning, undefined);

  // Someone below Manager can't upload: refused before anything is written.
  const forbidden = {};
  assert.equal((await route(receipt, forbidden, { allowed: false }).POST(request('4030', ''))).status, 403);
  assert.deepEqual(forbidden, {});

  // Replacing a scan moves the old Drive file to the trash.
  const oldScanLink = 'https://drive.google.com/file/d/old1/view';
  const replacing = {};
  const replaced = await (await route({ ...receipt, scannedFileLink: oldScanLink }, replacing).POST(request('4030', oldScanLink))).json();
  assert.equal(replaced.success, true);
  assert.deepEqual(replacing.trashed, { fileId: 'old1', trashed: true });

  // An earlier upload that never got saved on the DR is trashed too; a newer one is left.
  const retried = {};
  const leftovers = [{ id: 'orphan', createdTime: '2026-12-14T01:00:00.000Z' }, { id: 'scan1', createdTime: '2026-12-14T02:00:00.000Z' }, { id: 'concurrent', createdTime: '2026-12-14T03:00:00.000Z' }];
  assert.equal((await route(receipt, retried, { leftovers }).POST(request('4030', ''))).status, 200);
  assert.deepEqual(retried.tags, { deliveryReceiptScan: '4030' });
  assert.match(retried.query, /key='deliveryReceiptScan' and value='4030'/);
  assert.deepEqual(retried.trashedIds, ['orphan']);

  // A scan added since review must not be replaced by a stale confirmation.
  const stale = {};
  assert.equal((await route({ ...receipt, scannedFileLink: oldScanLink }, stale).POST(request('4030', ''))).status, 409);
  assert.deepEqual(stale, {});

  // An old file that can't be trashed still saves the new scan, with a warning.
  const stuck = {};
  const stuckBody = await (await route({ ...receipt, scannedFileLink: 'https://drive.google.com/file/d/old1/view' }, stuck, { renameFails: true }).POST(request('4030'))).json();
  assert.equal(stuckBody.success, true);
  assert.ok(stuck.recorded);
  assert.match(stuckBody.statusWarning, /could not be moved to the trash/);

  // A DR without a DeliveryDate is named with today's date and says so.
  const undated = {};
  const undatedBody = await (await route({ ...receipt, date: '' }, undated).POST(request('4030'))).json();
  assert.match(undated.uploadName, /^DR-\d{2}-\d{2}-\d{4}-4030-Honorable Dungca\.pdf$/);
  assert.match(undatedBody.statusWarning, /no date/);

  // A failed status update keeps the scan and reports a warning.
  const failing = {};
  const warned = await (await route(receipt, failing, { completeFails: true }).POST(request('4030'))).json();
  assert.equal(warned.success, true);
  assert.match(warned.statusWarning, /not marked completed: Sheets offline/);
  assert.ok(failing.recorded);

  // A sheet that can't hold the link fails before anything reaches Drive.
  const blocked = {};
  assert.equal((await route(receipt, blocked, { columnsFail: true }).POST(request('4030'))).status, 500);
  assert.equal(blocked.uploadParents, undefined);

  // Unknown DRs and bad numbers are rejected before anything is uploaded.
  const none = {};
  assert.equal((await route(receipt, none).POST(request('9999'))).status, 404);
  assert.equal((await route(receipt, none).POST(request('40a'))).status, 400);
  assert.equal(none.uploadParents, undefined);

  await trackerTests();
  await scanColumnTests();
  console.log('dr scan upload: ok');
}

function trackerModule(rows, writes) {
  const sheets = { spreadsheets: { values: {
    get: async () => ({ data: { values: rows } }),
    append: async (req) => { writes.append = req.requestBody.values[0]; },
    batchUpdate: async (req) => { writes.batch = req.requestBody.data; },
  } } };
  return load('src/lib/documentHandoverSheets.ts', {
    '@/lib/googleSheets': { getSheetsClient: async () => sheets, getDatabaseSpreadsheetId: async () => 'fixture' },
    '@/lib/userSheets': { getUserById: async () => null },
    '@/lib/documentScanReturn': load('src/lib/documentScanReturn.ts'),
  });
}

function entry(id, type, no, status) {
  return [id, type, no, 'Cust', 'tech', 'Tech', 'a', 'A', '2026-11-10', status];
}

async function trackerTests() {
  const input = { documentType: 'delivery_receipt', documentNumber: '4030', actor: session, resolveCustomerName: async () => 'Honorable Dungca' };

  // Handed over: received and verified stamped, status returned.
  let writes = {};
  assert.equal(await trackerModule([entry('h1', 'service_invoice', '4030', 'handed_over'), entry('h2', 'delivery_receipt', '4030', 'handed_over')], writes).returnDocumentFromScan(input), 'returned');
  assert.deepEqual(writes.batch.map((d) => d.range), ['DocumentHandover!J3', 'DocumentHandover!P3:R3', 'DocumentHandover!S3:U3']);
  assert.deepEqual(writes.batch[0].values, [['returned']]);
  assert.deepEqual(writes.batch[2].values[0].slice(0, 2), ['chris', 'Chris John Belaos']);

  // Received by After Sales: only the verification is stamped.
  writes = {};
  await trackerModule([entry('h2', 'delivery_receipt', '4030', 'received_by_after_sales')], writes).returnDocumentFromScan(input);
  assert.deepEqual(writes.batch.map((d) => d.range), ['DocumentHandover!J2', 'DocumentHandover!S2:U2']);

  // Returned or unassigned: untouched.
  writes = {};
  assert.equal(await trackerModule([entry('h2', 'delivery_receipt', '4030', 'returned')], writes).returnDocumentFromScan(input), 'already_returned');
  assert.equal(await trackerModule([entry('h2', 'delivery_receipt', '4030', 'unassigned')], writes).returnDocumentFromScan(input), 'unassigned');
  assert.deepEqual(writes, {});

  // No entry: a new, already returned one assigned to the uploader.
  writes = {};
  assert.equal(await trackerModule([], writes).returnDocumentFromScan(input), 'created');
  const row = writes.append;
  assert.deepEqual(row.slice(1, 6), ['delivery_receipt', '4030', 'Honorable Dungca', 'chris', 'Chris John Belaos']);
  assert.equal(row[9], 'returned');
  assert.equal(row[13], 'Created from scanned copy upload');
  assert.deepEqual([row[15], row[18]], ['chris', 'chris']);

}

/** The live tab stopped at AA (27 columns): writing AB:AD failed with "exceeds grid limits". */
async function scanColumnTests() {
  function sheetsWith(columnCount, headers) {
    const log = [];
    const sheets = { spreadsheets: {
      get: async () => ({ data: { sheets: [{ properties: { sheetId: 7, title: 'DeliveryReceipts', gridProperties: { columnCount } } }] } }),
      batchUpdate: async (req) => { log.push(['grow', req.requestBody.requests[0].updateSheetProperties.properties.gridProperties.columnCount]); },
      values: {
        get: async () => ({ data: { values: headers ? [headers] : [] } }),
        update: async (req) => { log.push(['headers', req.range, req.requestBody.values[0]]); },
      },
    } };
    const mod = load('src/lib/deliverySheets.ts', {
      '@/lib/googleSheets': { getSheetsClient: async () => sheets, getDatabaseSpreadsheetId: async () => 'fixture' },
      '@/lib/documentScanReturn': load('src/lib/documentScanReturn.ts'),
    });
    return { mod, log };
  }

  // 27 columns, no headers: grown to 30 and headed, once per instance.
  const narrow = sheetsWith(27, null);
  await narrow.mod.ensureDeliveryReceiptScanColumns();
  await narrow.mod.ensureDeliveryReceiptScanColumns();
  assert.deepEqual(narrow.log, [['grow', 30], ['headers', 'DeliveryReceipts!AB1:AD1', ['ScannedFileLink', 'ScannedAt', 'ScannedBy']]]);

  // Already provisioned: nothing written.
  const ready = sheetsWith(30, ['ScannedFileLink', 'ScannedAt', 'ScannedBy']);
  await ready.mod.ensureDeliveryReceiptScanColumns();
  assert.deepEqual(ready.log, []);

  // Columns taken by something else: refuse instead of overwriting.
  const taken = sheetsWith(30, ['Other']);
  await assert.rejects(() => taken.mod.ensureDeliveryReceiptScanColumns(), /already in use/);
  assert.deepEqual(taken.log, []);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
