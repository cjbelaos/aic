/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database and fake tracker workbooks. */
// Mirror tracker sync (plan 2026-12-18-sheets-mirror Task 7): the existing tracker writers, run for changed documents
// inside the mirror's write window, against in-memory copies of the trackers. Reads existing staging records only.
//   node --env-file=.env.local scripts/test-mirror-trackers.cjs
const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');
const { createFakeSheetsClient } = require('./lib/fake-sheets-client.cjs');

if (!usePostgresStaging()) { console.log('SKIP mirror-trackers: no STAGING_APP_DATABASE_URL'); process.exit(0); }
const window = new AsyncLocalStorage();
const fakes = createFakeSheetsClient({ windowOpen: () => window.getStore() === true });
const googleSheets = new Proxy({
  getSheetsClient: async () => fakes.client,
  withMirrorWrites: (fn) => window.run(true, fn),
  inMirrorWindow: () => window.getStore() === true,
  withSharedReads: (fn) => fn(),
}, { get: (t, k) => (k in t ? t[k] : k === '__esModule' || k === 'then' ? undefined : () => { throw new Error(`googleSheets.${String(k)} is not faked`); }) });
const h = createHarness({ '@/lib/googleSheets': googleSheets });
const db = h.load('src/lib/db/postgres.ts');
const { mirrorTrackers } = h.load('src/lib/mirror/trackers.ts');
const siSync = h.load('src/lib/serviceInvoiceTracker/sync.ts');
const soWriter = h.load('src/lib/salesOrders/trackerWriter.ts');

const ENV = {
  SERVICE_INVOICE_TRACKER_SPREADSHEET_ID: 'fake-si', SERVICE_INVOICE_TRACKER_SHEET_ID: '10', SERVICE_INVOICE_DIRECTORY_SPREADSHEET_ID: 'fake-dir',
  SALES_ORDER_DESTINATION_SPREADSHEET_ID: 'fake-so', SALES_ORDER_DESTINATION_TRACKER_SHEET_ID: '1',
  PROFORMA_TRACKER_SPREADSHEET_ID: 'fake-pfi', PROFORMA_SOURCE_SHEET_ID: '20',
};
const NONE = { serviceInvoices: [], salesOrders: [], proformas: [] };
const F = (f, v) => ({ f, v });

function build() {
  fakes.resetLog();
  fakes.addBook('fake-si', [{ sheetId: 10, title: 'Service Invoice', rows: [
    ['Category', 'Purchase Order No.', 'Date', 'Invoice No.', 'Customer Name', 'TIN', 'Address', 'Description', 'Classification', 'Total Amount'],
    ['PMS', '', 46000, '0001', 'Old Customer', F('=VLOOKUP(E2)', 'T1'), F('=VLOOKUP2(E2)', 'A1'), 'x', 'y', 100],
    ['PMS', '', 46001, '0002', 'Old Customer', F('=VLOOKUP(E3)', 'T1'), F('=VLOOKUP2(E3)', 'A1'), 'x', 'y', 100],
  ] }]);
  fakes.addBook('fake-dir', [{ sheetId: 30, title: 'Client Directory', rows: [['', 'Company Name', '', '', '', 'TIN', 'Address'], ['', 'Old Customer', '', '', '', '1', 'a']] }]);
  const so = ['Tracker No', 'Date', 'Category', 'PO', 'Customer', 'Remarks', 'Code', 'Name', 'Desc', 'Qty', 'Price', 'Disc', 'Tax', 'Total', 'PO link', 'Quote link', 'Q', 'R', 'S', 'T', 'PIC', 'Status', 'Elapsed'];
  fakes.addBook('fake-so', [{ sheetId: 1, title: 'Sales Order Tracker', rows: [so] }]);
  const pfi = Array.from({ length: 16 }, () => []);
  pfi[0] = ['Category', 'TR No.', 'Date', 'Invoice No.', 'Customer Name', 'TIN', 'Address', 'Description', 'Total Amount', '', '', '', '', '', '', '', '', 'Remarks'];
  pfi[5] = ['', '', '', 'PFI-032']; // the free placeholder for the proforma under test (row 6)
  pfi[14] = ['', '', '', '', '', F('=TIN()', 'T'), F('=ADDR()', 'A')]; // exemplar (row 15) with the lookup formulas
  fakes.addBook('fake-pfi', [{ sheetId: 20, title: 'PFI Tracker', rows: pfi }]);
}

let order, invoice, company;
(async () => {
  Object.assign(process.env, ENV);
  [order] = await db.dbQuery("select sales_order_id as id, customer_name_snapshot as customer, sales_order_no as no from aic.sales_orders where order_status = 'CONFIRMED' order by source_row limit 1");
  [invoice] = await db.dbQuery("select s.invoice_no as no, c.company_name as company from aic.service_invoices s join aic.companies c on c.company_id = s.customer_id where s.status = 'created' and s.sales_order_id is null and s.invoice_no ~ '^[0-9]+$' and s.invoice_no::int >= 1801 order by s.invoice_no::int desc limit 1");
  company = invoice.company;
  const proforma = (await db.dbQuery("select id, source_invoice_no as no, company_name as company from aic.proforma_invoices where source_invoice_no = 'PFI-032'"))[0];

  await run('mirror-trackers', [
    ['outside the mirror window the app still writes no tracker (saves are unchanged on PostgreSQL)', async () => {
      build();
      assert.deepEqual(await siSync.syncServiceInvoicesToTracker([invoice.no]), { results: [], customersAdded: [] });
      await soWriter.syncSalesOrderToTracker({ salesOrderNo: 'x', orderStatus: 'CONFIRMED' }, []);
      assert.equal(fakes.writeCount(), 0);
    }],
    ['nothing changed means no call and no write', async () => {
      build();
      assert.deepEqual(await mirrorTrackers(NONE), { serviceInvoices: null, salesOrders: 0, proformas: 0, failed: [], leftAlone: [] });
      assert.equal(fakes.writeCount(), 0);
    }],
    ['a changed service invoice lands in the accounting tracker with its formula columns intact', async () => {
      build();
      await db.inTransaction('test:mirror-trackers', () => db.txQuery("delete from aic.mirror_tracker_meta where kind = 'service_invoice' and key = $1", [invoice.no]));
      const result = await mirrorTrackers({ ...NONE, serviceInvoices: [invoice.no] });
      assert.ok(['added', 'updated'].includes(result.serviceInvoices.results[0].outcome), result.serviceInvoices.results[0].outcome); // 'updated' when the import carried the Sheets build's own note
      assert.equal(fakes.cell('fake-si', 'Service Invoice', 4, 3), invoice.no.padStart(4, '0'));
      assert.equal(fakes.cell('fake-si', 'Service Invoice', 4, 4), company);
      assert.equal(typeof fakes.cell('fake-si', 'Service Invoice', 4, 9), 'number');
      assert.equal(fakes.cell('fake-si', 'Service Invoice', 4, 5)?.f, '=VLOOKUP(E2)'); // TIN formula filled in, never overwritten with a value
      const writes = fakes.writeCount();
      assert.ok(writes > 0);
      // the same document again: already current, so no write at all
      fakes.resetLog();
      const again = await mirrorTrackers({ ...NONE, serviceInvoices: [invoice.no] });
      assert.equal(again.serviceInvoices.results[0].outcome, 'unchanged');
      assert.equal(fakes.writeCount(), 0);
      await db.inTransaction('test:mirror-trackers', () => db.txQuery("delete from aic.mirror_tracker_meta where kind = 'service_invoice' and key = $1", [invoice.no]));
    }],
    ['a changed sales order lands in the Sales Order Tracker and its formula column is kept', async () => {
      build();
      await mirrorTrackers({ ...NONE, salesOrders: [order.id] });
      const tab = fakes.tab('fake-so', 'Sales Order Tracker');
      const rows = tab.rows.slice(1).filter((r) => r[23] === order.id);
      assert.ok(rows.length >= 1, 'the order has at least one line on the tracker');
      assert.equal(rows[0][4], order.customer);
      assert.equal(tab.rows[0][23], 'AppSalesOrderId'); // the hidden id columns were reserved
      const rowIndex = tab.rows.indexOf(rows[0]);
      tab.rows[rowIndex][22] = F('=TODAY()-B2', 12); // column W, a formula the app never writes
      await mirrorTrackers({ ...NONE, salesOrders: [order.id] });
      assert.equal(tab.rows[rowIndex][22]?.f, '=TODAY()-B2');
    }],
    ['a changed proforma lands on its tracker row without touching the lookup formulas', async () => {
      assert.ok(proforma, 'staging has PFI-032');
      build();
      const result = await mirrorTrackers({ ...NONE, proformas: [proforma.id] });
      assert.equal(result.proformas, 1);
      const row = (i) => fakes.cell('fake-pfi', 'PFI Tracker', 6, i);
      assert.equal(row(3), 'PFI-032');
      assert.equal(row(4), proforma.company);
      assert.equal(typeof row(2), 'number'); // the date serial
      assert.equal(row(5)?.f, '=TIN()'); // lookup formulas copied from the exemplar row
    }],
    ['an unconfigured tracker ID is a clear error on each document, never a live file', async () => {
      build();
      const saved = { ...process.env };
      delete process.env.SERVICE_INVOICE_TRACKER_SPREADSHEET_ID;
      const si = await mirrorTrackers({ ...NONE, serviceInvoices: [invoice.no] });
      assert.deepEqual([si.failed[0].kind, si.failed[0].key], ['serviceInvoices', invoice.no]);
      assert.match(si.failed[0].error, /SERVICE_INVOICE_TRACKER_SPREADSHEET_ID is not set/);
      delete process.env.SALES_ORDER_DESTINATION_SPREADSHEET_ID;
      assert.match((await mirrorTrackers({ ...NONE, salesOrders: [order.id] })).failed[0].error, /Sales Order Tracker is not configured/);
      delete process.env.PROFORMA_TRACKER_SPREADSHEET_ID; delete process.env.PROFORMA_SOURCE_SPREADSHEET_ID;
      assert.match((await mirrorTrackers({ ...NONE, proformas: [proforma.id] })).failed[0].error, /PROFORMA_SOURCE_SPREADSHEET_ID is not set/);
      Object.assign(process.env, saved);
      assert.equal(fakes.writeCount(), 0);
      await db.inTransaction('test:mirror-trackers', () => db.txQuery("delete from aic.mirror_tracker_meta where kind = 'service_invoice' and key = $1", [invoice.no]));
    }],
    // Final review I3: a row a person filled in is never overwritten; only rows the mirror itself wrote (or exact matches) are.
    ['a proforma row filled in by hand is left alone and reported', async () => {
      build();
      fakes.tab('fake-pfi', 'PFI Tracker').rows[5] = ['', 'HAND-TR', 46000, 'PFI-032', 'Hand Co'];
      const r = await mirrorTrackers({ ...NONE, proformas: [proforma.id] });
      // left alone on purpose, not a failure: a failure would keep it queued and put the whole proforma queue into retry backoff
      assert.deepEqual([r.failed.length, r.leftAlone.length, r.leftAlone[0]?.kind, r.leftAlone[0]?.key, r.proformas], [0, 1, 'proformas', proforma.id, 0]);
      assert.match(r.leftAlone[0].reason, /already in use|changed on the source tracker/);
      assert.equal(fakes.cell('fake-pfi', 'PFI Tracker', 6, 4), 'Hand Co');
    }],
    ['a proforma row the mirror wrote is rewritten on change, but not after someone edits it', async () => {
      build();
      await db.inTransaction('test:mirror-trackers', () => db.txQuery("delete from aic.mirror_tracker_meta where kind = 'proforma'"));
      assert.equal((await mirrorTrackers({ ...NONE, proformas: [proforma.id] })).proformas, 1);
      const tab = fakes.tab('fake-pfi', 'PFI Tracker');
      const total = tab.rows[5][8];
      tab.rows[5][8] = 1; // someone typed over the total
      const edited = await mirrorTrackers({ ...NONE, proformas: [proforma.id] });
      assert.deepEqual([edited.failed.length, edited.leftAlone.length], [0, 1]);
      assert.equal(tab.rows[5][8], 1);
      // the database changed since the mirror's last write: the row still holds what the mirror wrote, so it is rewritten
      await db.inTransaction('test:mirror-trackers', () => db.txQuery("update aic.mirror_tracker_meta set meta = jsonb_set(meta, '{values,7}', '1') where kind = 'proforma' and key = $1", [proforma.id]));
      const rewritten = await mirrorTrackers({ ...NONE, proformas: [proforma.id] });
      assert.deepEqual([rewritten.failed.length, rewritten.proformas], [0, 1]);
      assert.equal(tab.rows[5][8], total);
    }],
  ]).finally(async () => {
    await db.inTransaction('test:mirror-trackers', () => db.txQuery("delete from aic.mirror_tracker_meta where kind in ('service_invoice', 'proforma')"));
    await closePool();
  });
})();
