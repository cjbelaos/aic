/* eslint-disable @typescript-eslint/no-require-imports -- Offline test: no database, no Google. */
// On PostgreSQL (staging) these follow-up syncs are not ported yet. They must do nothing:
// no Google call at all, and no error that would report the user's save as failed.
const assert = require('node:assert/strict');
const { createHarness, run } = require('./lib/ts-harness.cjs');

process.env.DATA_BACKEND = 'postgres';
process.env.DATABASE_URL = 'postgres://unused:unused@127.0.0.1:1/unused'; // a gate that reaches the database fails fast

// Records every attempt, so a call whose error is swallowed is still caught.
const calls = [];
const record = (what) => new Proxy({}, {
  get: (_t, name) => (name === '__esModule' || name === 'then' ? undefined : () => { calls.push(`${what}.${String(name)}`); throw new Error('Google used'); }),
});
const { load } = createHarness({ '@/lib/googleSheets': record('googleSheets'), googleapis: { google: record('googleapis') } });

const quiet = (name, action) => [name, async () => {
  calls.length = 0;
  await action();
  assert.deepEqual(calls, []);
}];

const order = { salesOrderId: 'SO-ID', salesOrderNo: 'AIC-SO-TEST', orderStatus: 'CONFIRMED', customerPONo: 'PO' };
const invoices = (kind) => load(`src/lib/${kind}InvoiceSheets.ts`);

// A Drive client that only notes what reaches Google.
const reached = [];
const fakeDriveApi = () => ({ files: Object.fromEntries(['create', 'update', 'delete', 'get'].map((op) => [op, async () => { reached.push(op); return { data: { name: 'SI-SCANNED_x' } }; }])) });
const driveHarness = () => createHarness({ googleapis: { google: { auth: { OAuth2: class { setCredentials() {} } }, drive: fakeDriveApi } } });
Object.assign(process.env, { GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x', GOOGLE_REFRESH_TOKEN: 'x' });

run('staging-google-gates', [
  quiet('Sales Order Tracker sync is skipped', () => load('src/lib/salesOrders/trackerWriter.ts').syncSalesOrderToTracker(order, [])),
  quiet('service invoice discount sync is skipped', async () => assert.deepEqual(await invoices('service').syncSalesOrderInvoiceDiscounts({ order, items: [] }), {})),
  quiet('sales invoice discount sync is skipped', async () => assert.deepEqual(await invoices('sales').syncSalesOrderInvoiceDiscounts({ order, items: [] }), {})),
  quiet('service report link sync is skipped', () => invoices('service').syncServiceInvoiceReportLink('1', 'SR-ID', 'ACKNOWLEDGED')),
  quiet('service invoice PO/TR reference sync is skipped', () => invoices('service').syncSalesOrderServiceInvoiceReferences('SO-ID')),
  quiet('sales invoice PO/TR reference sync is skipped', () => invoices('sales').syncSalesOrderServiceInvoiceReferences('SO-ID')),
  quiet('delivery receipt reference sync is skipped', () => load('src/lib/deliverySheets.ts').syncSalesOrderDeliveryReferences('SO-ID')),
  quiet('invoice tracker sync is skipped', async () => assert.deepEqual(await load('src/lib/serviceInvoiceTracker/sync.ts').syncServiceInvoicesToTracker(), { results: [], customersAdded: [] })),
  quiet('replacing a scan leaves the earlier Drive file alone', async () => {
    const touched = [];
    const drive = { files: { get: async () => { touched.push('get'); return { data: { name: 'SI-SCANNED_x' } }; }, update: async () => { touched.push('update'); } } };
    assert.equal(await load('src/lib/scannedCopyDrive.ts').markReplacedScan(drive, 'https://drive.google.com/file/d/abcdefghij/view'), undefined);
    assert.deepEqual(touched, []);
  }),
  ['Drive clients can add files but never change or delete one', async () => {
    reached.length = 0;
    const drive = await driveHarness().load('src/lib/googleSheets.ts').getDriveUploadClient();
    await assert.rejects(drive.files.update({ fileId: 'x' }), /staging/i);
    await assert.rejects(drive.files.delete({ fileId: 'x' }), /staging/i);
    await drive.files.create({});
    assert.deepEqual(reached, ['create']);
  }],
  ['production keeps full Drive access', async () => {
    reached.length = 0;
    process.env.DATA_BACKEND = 'sheets';
    try {
      const drive = await driveHarness().load('src/lib/googleSheets.ts').getDriveUploadClient();
      await drive.files.update({}); await drive.files.delete({});
      assert.deepEqual(reached, ['update', 'delete']);
    } finally { process.env.DATA_BACKEND = 'postgres'; }
  }],
  quiet('removing a receipt leaves the Drive file', () => load('src/lib/receiptUpload.ts').deleteReceiptFile('file-id')),
]);
