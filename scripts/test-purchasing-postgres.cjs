/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test. */
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Staging database configuration required.');
const harness = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = harness.load('src/lib/db/postgres.ts');
const purchaseRequests = harness.load('src/lib/purchaseRequests/sheets.ts');

run('purchasing-postgres', [
  ['purchase request snapshot reads all three tables', async () => {
    const [prs, items, links] = await Promise.all([
      db.dbQuery('select count(*)::int count from aic.purchase_requests'),
      db.dbQuery('select count(*)::int count from aic.purchase_request_items'),
      db.dbQuery('select count(*)::int count from aic.purchase_request_links'),
    ]);
    const snapshot = await purchaseRequests.readPurchaseRequestSnapshot();
    assert.equal(snapshot.prs.length, prs[0].count);
    assert.equal(snapshot.items.length, items[0].count);
    assert.equal(snapshot.links.length, links[0].count);
  }],
  ['purchase request PO status map reads PostgreSQL', async () => {
    const [sample] = await db.dbQuery('select po_number, status from aic.purchase_orders order by source_row limit 1');
    assert.ok(sample);
    const statuses = await purchaseRequests.readPoStatusMap();
    assert.equal(statuses.get(sample.po_number), sample.status.toLowerCase());
  }],
  ['no leftover delivery receipt rows', async () => {
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.delivery_receipts where source_row is null');
    assert.equal(count, 0);
  }],
]).then(() => closePool(), async (error) => { await closePool(); throw error; });
