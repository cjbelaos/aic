/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS harness loads server modules with isolated Sheets mocks. */
const assert = require('node:assert/strict');
const { load } = require('./test-service-invoice-tracker.cjs');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const item = (description, unitPrice, extra = {}) => ({ description, quantity: 1, unitPrice, ...extra });

// ---------- Task 1: Sales row rules ----------
const projection = () => load('src/lib/salesInvoiceTracker/projection.ts');
const base = { invoiceNo: '2313', status: 'created', date: '2026-12-21', companyName: 'X', items: [item('SEDIMENT FILTER', 1000)] };

test('isInSalesScope: 2313+ numeric non-drafts only', () => {
  const p = projection();
  assert.equal(p.SALES_TRACKER_FIRST_INVOICE, 2313);
  assert.equal(p.isInSalesScope('2313', 'created'), true);
  assert.equal(p.isInSalesScope('2312', 'created'), false);
  assert.equal(p.isInSalesScope('0802', 'created'), false);
  assert.equal(p.isInSalesScope('2313', 'draft'), false);
  assert.equal(p.isInSalesScope('DRAFT-1797235003413', 'draft'), false);
  assert.equal(p.isInSalesScope('2314', 'cancelled'), true);
  assert.equal(p.isInSalesScope('ABC', 'created'), false);
});

test('salesTrackerCategory follows Project > Treatment Package > Supplies/Consumables > Parts', () => {
  const { salesTrackerCategory: c } = projection();
  assert.equal(c(['Project', 'Parts']), 'Project');
  assert.equal(c(['Parts', 'Project']), 'Project');
  assert.equal(c(['Supplies', 'Treatment Package']), 'Treatment Package');
  assert.equal(c(['Parts', 'Supplies']), 'Supplies/ Consumables');
  assert.equal(c(['Consumables', 'Supplies']), 'Supplies/ Consumables');
  assert.equal(c(['Consumables']), 'Supplies/ Consumables');
  assert.equal(c(['Parts']), 'Parts');
  assert.equal(c(['Treatment Package']), 'Treatment Package');
  assert.equal(c([]), '');
  assert.equal(c(undefined), '');
  assert.equal(c(['Unknown']), '');
});

test('projectSalesTrackerRow: created invoice', () => {
  const r = projection().projectSalesTrackerRow({ ...base, poNo: 'SJEM-101526', manualCategories: ['Consumables', 'Supplies'] });
  assert.deepEqual(r, { a: 'Supplies/ Consumables', b: 'SJEM-101526', c: 46377, e: 'X', h: 'SEDIMENT FILTER', j: 1000 });
});

test('projectSalesTrackerRow: cancelled and void keep category, blank the rest', () => {
  const p = projection();
  for (const status of ['cancelled', 'void', 'deleted']) {
    assert.deepEqual(p.projectSalesTrackerRow({ ...base, status, manualCategories: ['Project'] }), { a: 'Project', b: 'CANCELLED', c: '', e: '', h: '', j: '' }, status);
  }
  assert.equal(p.projectSalesTrackerRow({ ...base, status: 'cancelled' }).a, '');
});

test('cancelledSalesRowFromLastWritten keeps only the category', () => {
  assert.deepEqual(projection().cancelledSalesRowFromLastWritten(['Parts', 'P', 46377, 'X', 'd', 5]), { a: 'Parts', b: 'CANCELLED', c: '', e: '', h: '', j: '' });
});

// ---------- Task 2: sync ----------
const HEADER = ['Category', 'Purchase Order No.', 'Date', 'Invoice No.', 'Customer Name', 'TIN', 'Address', 'Description', 'Classification', 'Total Amount'];
const LOOKUP_F = "=ifna(xlookup(E2,'Client Directory'!$B$2:$B,'Client Directory'!$F$2:$F),\"\")";
const LOOKUP_G = "=ifna(xlookup(E2,'Client Directory'!$B$2:$B,'Client Directory'!$G$2:$G),\"\")";
const trackerRow = (d, cells = {}) => { const row = ['', '', '', d, '', LOOKUP_F, LOOKUP_G, '', '', '']; for (const [k, v] of Object.entries(cells)) row[Number(k)] = v; return row; };
const TRACKER_ID = '1izCz-qWLqLhAxOeUtn8qp11iLpdxRn3qnhxumutB43A';
const SOURCE_ID = '14G57IKQ73FCxjZyba216vZlsbsqPYsgPGsjVKzcyzwY';
const salesWorld = ({ trackerRows, dbRows, summaries, directory = ['X'], companies, readDelay = 0, log = [] }) => {
  const calls = [];
  const db = { rows: dbRows };
  const sheets = { spreadsheets: {
    get: async () => ({ data: { sheets: [{ properties: { sheetId: 355757038, title: 'Sales Invoice', gridProperties: { rowCount: 1481 } } }] } }),
    batchUpdate: async (req) => { calls.push(['trackerBatchUpdate', req]); },
    values: {
      get: async (req) => {
        if (req.spreadsheetId === SOURCE_ID) return { data: { values: [['', 'Company Name', '', '', '', 'TIN', 'Address'], ...directory.map(n => ['', n, '', '', '', '', ''])] } };
        assert.equal(req.spreadsheetId, 'db'); calls.push(['dbGet', req.range]); return { data: { values: db.rows } };
      },
      batchGet: async (req) => {
        if (req.spreadsheetId === TRACKER_ID) { log.push('start'); if (readDelay) await new Promise(r => setTimeout(r, readDelay)); log.push('end'); return { data: { valueRanges: [{ values: trackerRows }] } }; }
        return { data: { valueRanges: req.ranges.map(range => ({ values: [[db.rows[Number(range.match(/T(\d+)$/)[1]) - 1][19] ?? '']] })) } };
      },
      append: async (req) => { calls.push(['append', req]); },
      batchUpdate: async (req) => { calls.push(['dbWrite', req]); for (const entry of req.requestBody.data) { assert.match(entry.range, /^SalesInvoices!T/); db.rows[Number(entry.range.match(/T(\d+)$/)[1]) - 1][19] = entry.values[0][0]; } },
    },
  } };
  const mocks = {
    '@/lib/googleSheets': { getSheetsClient: async () => sheets, getDatabaseSpreadsheetId: async () => 'db' },
    '@/lib/serviceInvoiceSheets': { getServiceInvoices: async () => [] },
    '@/lib/salesInvoiceSheets': { getServiceInvoices: async () => summaries() },
    '@/lib/companySheets': { getCompanies: async () => companies ?? [{ companyId: 'C1', companyName: 'X', tin: '1', address: 'A' }] },
    '@/lib/salesOrders/repository': { readSalesOrderItemsAll: async () => [] },
  };
  const serviceSync = load('src/lib/serviceInvoiceTracker/sync.ts', mocks);
  const salesSync = load('src/lib/salesInvoiceTracker/sync.ts', { ...mocks, '@/lib/serviceInvoiceTracker/sync': serviceSync });
  return { calls, db, serviceSync, salesSync, log };
};
const dbRow = (no, status, meta = {}) => { const r = Array(21).fill(''); r[0] = no; r[8] = status; r[19] = JSON.stringify({ assignedPicUserId: 'U9', assignedPicName: 'Pic', manualCategories: ['Parts'], ...meta }); return r; };
const summary = (no, extra = {}) => ({ invoiceNo: no, status: 'created', date: '2026-12-21', customerId: 'C1', companyName: 'X', manualCategories: ['Consumables', 'Supplies'], items: [item('SEDIMENT FILTER', 1000)], ...extra });
const salesTrackerRows = () => [HEADER, trackerRow('2311', { 0: 'Project', 4: 'OLD', 7: 'typed by accountants', 9: 5 }), trackerRow('2312', { 0: 'Project', 4: 'OLD', 7: 'typed by accountants', 9: 6 })];

test('sales sync: 2313 is appended; 2251-2312 are never planned', async () => {
  const w = salesWorld({ trackerRows: salesTrackerRows(), dbRows: [Array(21).fill('H'), dbRow('2311', 'created'), dbRow('2312', 'created'), dbRow('2313', 'created')], summaries: () => [summary('2311'), summary('2312'), summary('2313', { poNo: 'SJEM-101526' })] });
  const report = await w.salesSync.syncSalesInvoicesToTracker();
  assert.deepEqual(report.results.map(r => [r.invoiceNo, r.outcome, r.row]), [['2313', 'added', 4]]);
  const batch = w.calls.find(c => c[0] === 'trackerBatchUpdate')[1].requestBody.requests;
  assert.ok(batch.every(r => !r.updateCells || r.updateCells.range.startRowIndex === 3), 'only row 4 is written');
  const written = batch.filter(r => r.updateCells).map(r => r.updateCells.rows[0].values.map(v => v.userEnteredValue && (v.userEnteredValue.stringValue ?? v.userEnteredValue.numberValue)));
  assert.deepEqual(written[0], ['Supplies/ Consumables', 'SJEM-101526', 46377]);
  assert.ok(written.some(v => v[0] === '2313'), 'D written on the appended row');
});

test('sales sync: metadata keeps the PIC and categories beside trackerSync', async () => {
  const w = salesWorld({ trackerRows: salesTrackerRows(), dbRows: [Array(21).fill('H'), dbRow('2313', 'created')], summaries: () => [summary('2313')] });
  await w.salesSync.syncSalesInvoicesToTracker(['2313']);
  const meta = JSON.parse(w.db.rows[1][19]);
  assert.equal(meta.assignedPicUserId, 'U9'); assert.deepEqual(meta.manualCategories, ['Parts']);
  assert.equal(meta.trackerSync.status, 'synced'); assert.equal(meta.trackerSync.row, 4);
  assert.deepEqual(meta.trackerSync.values, ['Supplies/ Consumables', '', 46377, 'X', 'SEDIMENT FILTER', 1000]);
});

test('sales sync: cancelled invoice (customer unknown) gets the accountants\' CANCELLED row, not a failure', async () => {
  const rows = [...salesTrackerRows(), trackerRow('2314')];
  const w = salesWorld({ trackerRows: rows, dbRows: [Array(21).fill('H'), dbRow('2314', 'cancelled')], summaries: () => [summary('2314', { status: 'cancelled', customerId: 'GONE', manualCategories: ['Project'] })] });
  const report = await w.salesSync.syncSalesInvoicesToTracker();
  assert.deepEqual(report.results.map(r => [r.invoiceNo, r.outcome]), [['2314', 'added']]);
  assert.deepEqual(JSON.parse(w.db.rows[1][19]).trackerSync.values, ['Project', 'CANCELLED', '', '', '', '']);
  assert.deepEqual(w.calls.filter(c => c[0] === 'append'), [], 'no customer is added to the directory');
});

test('sales sync: deleted invoice never written is skipped; written one becomes CANCELLED keeping A', async () => {
  const rows = [...salesTrackerRows(), trackerRow('2314', { 0: 'Parts', 2: 46377, 4: 'X', 7: 'd', 9: 5 })];
  const w = salesWorld({ trackerRows: rows, dbRows: [Array(21).fill('H'), dbRow('2313', 'deleted'), dbRow('2314', 'deleted', { trackerSync: { status: 'synced', row: 4, syncedAt: 'x', values: ['Parts', '', 46377, 'X', 'd', 5] } })], summaries: () => [] });
  const report = await w.salesSync.syncSalesInvoicesToTracker();
  assert.deepEqual(report.results.map(r => [r.invoiceNo, r.outcome]), [['2314', 'updated']]);
  assert.deepEqual(JSON.parse(w.db.rows[2][19]).trackerSync.values, ['Parts', 'CANCELLED', '', '', '', '']);
});

test('sales sync: a row an accountant filled for that number is left alone (needs_review)', async () => {
  const rows = [...salesTrackerRows(), trackerRow('2313', { 0: 'Project', 4: 'TYPED', 7: 'by hand', 9: 9 })];
  const w = salesWorld({ trackerRows: rows, dbRows: [Array(21).fill('H'), dbRow('2313', 'created')], summaries: () => [summary('2313')] });
  const report = await w.salesSync.syncSalesInvoicesToTracker();
  assert.equal(report.results[0].outcome, 'needs_review');
  assert.deepEqual(w.calls.filter(c => c[0] === 'trackerBatchUpdate'), []);
});

test('sales sync: new customer is added to the Client Directory once', async () => {
  const w = salesWorld({ trackerRows: salesTrackerRows(), dbRows: [Array(21).fill('H'), dbRow('2313', 'created'), dbRow('2314', 'created')], directory: ['OTHER'], summaries: () => [summary('2313'), summary('2314')] });
  const report = await w.salesSync.syncSalesInvoicesToTracker();
  assert.deepEqual(report.customersAdded, ['X']);
  assert.equal(w.calls.filter(c => c[0] === 'append').length, 1);
});

test('service and sales syncs run one at a time', async () => {
  const log = [];
  const w = salesWorld({ trackerRows: salesTrackerRows(), dbRows: [Array(21).fill('H'), dbRow('2313', 'created')], summaries: () => [summary('2313')], readDelay: 20, log });
  await Promise.all([w.salesSync.syncSalesInvoicesToTracker(['2313']), w.salesSync.syncSalesInvoicesToTracker(['2313'])]);
  assert.deepEqual(log, ['start', 'end', 'start', 'end']);
});

test('sales sync: the sheet id is Sales Invoice 355757038 and the headers are checked', async () => {
  const rows = salesTrackerRows(); rows[0] = [...HEADER]; rows[0][7] = 'Item';
  const w = salesWorld({ trackerRows: rows, dbRows: [Array(21).fill('H'), dbRow('2313', 'created')], summaries: () => [summary('2313')] });
  await assert.rejects(w.salesSync.syncSalesInvoicesToTracker(['2313']), { message: 'Sales Invoice tracker headers changed; sync stopped to protect its data.' });
  assert.equal(JSON.parse(w.db.rows[1][19]).trackerSync.status, 'failed');
});

// ---------- Task 3: mirror queue ----------
const mirror = (salesImpl) => load('src/lib/mirror/trackers.ts', {
  '@/lib/db/postgres': {}, '@/lib/googleSheets': { withMirrorWrites: (fn) => fn() },
  '@/lib/serviceInvoiceTracker/sync': { syncServiceInvoicesToTracker: async (keys) => ({ results: keys.map(k => ({ invoiceNo: k, outcome: 'added' })), customersAdded: [] }) },
  '@/lib/salesInvoiceTracker/sync': { syncSalesInvoicesToTracker: salesImpl },
  '@/lib/salesOrders/trackerWriter': {}, '@/lib/salesOrders/repository': {}, '@/lib/proforma/repository': {}, '@/lib/proforma/tracker': {},
});
const NONE = { serviceInvoices: [], salesInvoices: [], salesOrders: [], proformas: [] };

test('mirrorTrackers: Sales Invoices are copied and reported under salesInvoices', async () => {
  const m = mirror(async (keys) => ({ results: keys.map(k => ({ invoiceNo: k, outcome: 'added', row: 4 })), customersAdded: [] }));
  const r = await m.mirrorTrackers({ ...NONE, salesInvoices: ['2313'] });
  assert.deepEqual(r.salesInvoices.results, [{ invoiceNo: '2313', outcome: 'added', row: 4 }]);
  assert.deepEqual(r.failed, []);
});

test('mirrorTrackers: a Sales failure is reported by key and never stops Service Invoices', async () => {
  const m = mirror(async () => ({ results: [{ invoiceNo: '2313', outcome: 'failed', reason: 'Quota' }], customersAdded: [] }));
  const r = await m.mirrorTrackers({ ...NONE, serviceInvoices: ['1801'], salesInvoices: ['2313'] });
  assert.deepEqual(r.failed, [{ kind: 'salesInvoices', key: '2313', error: 'Quota' }]);
  assert.equal(r.serviceInvoices.results[0].outcome, 'added');
  const thrown = await mirror(async () => { throw new Error('Sheets down'); }).mirrorTrackers({ ...NONE, salesInvoices: ['2313', '2314'] });
  assert.deepEqual(thrown.failed.map(f => [f.kind, f.key, f.error]), [['salesInvoices', '2313', 'Sheets down'], ['salesInvoices', '2314', 'Sheets down']]);
});

test('mirror registry feeds the Sales queue from SalesInvoices and SalesInvoiceItems', () => {
  const fs = require('node:fs');
  const registry = fs.readFileSync('src/lib/mirror/registry.ts', 'utf8');
  const worker = fs.readFileSync('src/lib/mirror/worker.ts', 'utf8');
  assert.match(registry, /salesInvoices: "Tracker:SalesInvoices"/);
  assert.match(registry, /SalesInvoiceItems: \{ queue: TRACKER_QUEUES\.salesInvoices, parentColumn: "invoice_no" \}/);
  assert.match(worker, /SalesInvoiceItems: \{ kind: "salesInvoices", lookup: \{ table: "aic\.sales_invoice_items", keyColumn: "id", documentColumn: "invoice_no" \} \}/);
});

// ---------- Task 4: admin route ----------
const routeWith = ({ admin = true, postgres = false, rejects = false }) => load('src/app/api/sales-invoices/tracker-sync/route.ts', {
  'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
  '@/lib/db/postgres': { isPostgresBackend: () => postgres },
  '@/lib/auth/session': { requireAuthenticatedSession: async () => ({ userId: 'u1' }), isAdminUser: () => admin },
  '@/lib/salesInvoiceTracker/sync': { syncSalesInvoicesToTracker: async () => { if (rejects) throw new Error('Sales Invoice tracker headers changed; sync stopped to protect its data.'); return { results: [{ invoiceNo: '2313', outcome: 'added', row: 667 }], customersAdded: [] }; } },
});

test('sales tracker-sync route: admin gets the report, non-admin 403, PostgreSQL 409, failure 500', async () => {
  let res = await routeWith({}).POST();
  assert.equal(res.status, 200); assert.deepEqual((await res.json()).results[0], { invoiceNo: '2313', outcome: 'added', row: 667 });
  res = await routeWith({ admin: false }).POST();
  assert.equal(res.status, 403);
  res = await routeWith({ postgres: true }).POST();
  assert.equal(res.status, 409);
  res = await routeWith({ rejects: true }).POST();
  assert.equal(res.status, 500); assert.match((await res.json()).error, /headers changed/);
});

module.exports = { tests, test };
if (require.main === module) {
  (async () => {
    let failed = 0;
    for (const t of tests) {
      try { await t.fn(); console.log(`ok   ${t.name}`); }
      catch (error) { failed++; console.log(`FAIL ${t.name}\n     ${String(error && error.message || error).split('\n').join('\n     ')}`); }
    }
    console.log(`${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
  })();
}
