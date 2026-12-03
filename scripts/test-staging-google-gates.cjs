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

run('staging-google-gates', [
  quiet('Sales Order Tracker sync is skipped', () => load('src/lib/salesOrders/trackerWriter.ts').syncSalesOrderToTracker(order, [])),
  quiet('service invoice discount sync is skipped', async () => assert.deepEqual(await invoices('service').syncSalesOrderInvoiceDiscounts({ order, items: [] }), {})),
  quiet('sales invoice discount sync is skipped', async () => assert.deepEqual(await invoices('sales').syncSalesOrderInvoiceDiscounts({ order, items: [] }), {})),
  quiet('service report link sync is skipped', () => invoices('service').syncServiceInvoiceReportLink('1', 'SR-ID', 'ACKNOWLEDGED')),
  quiet('service invoice PO/TR reference sync is skipped', () => invoices('service').syncSalesOrderServiceInvoiceReferences('SO-ID')),
  quiet('sales invoice PO/TR reference sync is skipped', () => invoices('sales').syncSalesOrderServiceInvoiceReferences('SO-ID')),
  quiet('delivery receipt reference sync is skipped', () => load('src/lib/deliverySheets.ts').syncSalesOrderDeliveryReferences('SO-ID')),
]);
