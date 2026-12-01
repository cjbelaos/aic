/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test. */
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Staging database configuration required.');
const harness = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = harness.load('src/lib/db/postgres.ts');
const purchaseRequests = harness.load('src/lib/purchaseRequests/sheets.ts');
const purchaseOrders = harness.load('src/lib/purchaseOrderSheets.ts');
const actor = 'test:purchasing';
const rollback = new Error('rollback');
async function inRolledBack(work) {
  await assert.rejects(db.inTransaction(actor, async () => {
    await work();
    throw rollback;
  }), error => error === rollback || (() => { throw error; })());
}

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
  ['purchase orders and status history read PostgreSQL', async () => {
    const [{ count: poCount }] = await db.dbQuery('select count(*)::int count from aic.purchase_orders');
    const [{ count: historyCount }] = await db.dbQuery('select count(*)::int count from aic.purchase_order_status_history');
    assert.equal((await purchaseOrders.getPurchaseOrders()).length, poCount);
    assert.equal((await purchaseOrders.getPOStatusHistory()).length, historyCount);
  }],
  ['purchase order draft create, update and delete roll back', () => inRolledBack(async () => {
    const [existing] = await db.txQuery('select po_number, supplier_id from aic.purchase_orders where supplier_id is not null order by source_row limit 1');
    assert.ok(existing);
    const created = await purchaseOrders.processPurchaseOrder({
      supplierId: existing.supplier_id,
      date: '2026-12-01',
      preparedBy: actor,
      comments: 'test draft',
      status: 'draft',
      items: [{
        itemNo: 1,
        description: 'TEST ITEM',
        quantity: 2,
        unit: 'PC',
        pricePerUnit: 12.5,
        totalAmount: 25,
      }],
    }, actor);
    assert.match(created.poNumber, /^DRAFT-/);
    assert.equal(created.status, 'draft');
    assert.equal(created.totalAmount, 25);
    const [header] = await db.txQuery('select po_number, status, total_amount, created_by, updated_by from aic.purchase_orders where po_number = $1', [created.poNumber]);
    assert.equal(header.status, 'draft');
    assert.equal(Number(header.total_amount), 25);
    assert.equal(header.created_by, actor);
    assert.equal(header.updated_by, actor);
    const updatedResult = await purchaseOrders.updatePurchaseOrder(created.poNumber, {
      comments: 'updated draft',
      status: 'created',
      items: [{
        itemNo: 1,
        description: 'UPDATED TEST ITEM',
        quantity: 3,
        unit: 'PC',
        pricePerUnit: 10,
        totalAmount: 30,
      }],
    }, actor);
    assert.notEqual(updatedResult.poNumber, created.poNumber);
    const [updated] = await db.txQuery('select status, comments, total_amount from aic.purchase_orders where po_number = $1', [updatedResult.poNumber]);
    assert.equal(updated.status, 'created');
    assert.equal(updated.comments, 'updated draft');
    assert.equal(Number(updated.total_amount), 30);
    await purchaseOrders.deletePurchaseOrder(updatedResult.poNumber);
    const [deleted] = await db.txQuery('select status from aic.purchase_orders where po_number = $1', [updatedResult.poNumber]);
    assert.equal(deleted.status, 'deleted');
  })],
  ['purchase request allocator advances past a rekeyed ID', async () => {
    assert.deepEqual(purchaseRequests.allocateIds('PR', ['PR-000099', 'PR-000100~r12'], 2), ['PR-000101', 'PR-000102']);
  }],
  ['purchase request header and item update by primary key', () => inRolledBack(async () => {
    const snapshot = await purchaseRequests.readPurchaseRequestSnapshot();
    const pr = snapshot.prs.find(entry => snapshot.items.some(item => item.prId === entry.prId));
    assert.ok(pr);
    const item = snapshot.items.find(entry => entry.prId === pr.prId);
    await purchaseRequests.savePurchaseRequestRow({ ...pr, purpose: 'test purpose', version: pr.version + 1, updatedBy: actor });
    await purchaseRequests.updatePurchaseRequestItemRow({ ...item, remarks: 'test remarks', updatedBy: actor });
    const [header] = await db.txQuery('select purpose, version, updated_by from aic.purchase_requests where pr_id = $1', [pr.prId]);
    const [line] = await db.txQuery('select remarks, updated_by from aic.purchase_request_items where pr_item_id = $1', [item.prItemId]);
    assert.equal(header.purpose, 'test purpose');
    assert.equal(Number(header.version), pr.version + 1);
    assert.equal(header.updated_by, actor);
    assert.equal(line.remarks, 'test remarks');
    assert.equal(line.updated_by, actor);
  })],
  ['purchase request item replacement preserves keyed values', () => inRolledBack(async () => {
    const snapshot = await purchaseRequests.readPurchaseRequestSnapshot();
    const pr = snapshot.prs.find(entry => snapshot.items.some(item => item.prId === entry.prId));
    assert.ok(pr);
    const item = snapshot.items.find(entry => entry.prId === pr.prId);
    await purchaseRequests.replacePurchaseRequestItems(pr.prId, [{ ...item, remarks: 'replaced', updatedBy: actor }]);
    const [saved] = await db.txQuery('select count(*)::int count, max(remarks) remarks from aic.purchase_request_items where pr_id = $1', [pr.prId]);
    assert.equal(saved.count, 1);
    assert.equal(saved.remarks, 'replaced');
  })],
  ['purchase order links replace and rename by key', () => inRolledBack(async () => {
    const [first, second] = await db.txQuery('select po_number from aic.purchase_orders order by source_row limit 2');
    const snapshot = await purchaseRequests.readPurchaseRequestSnapshot();
    const item = snapshot.items[0];
    assert.ok(first && second && item);
    await purchaseRequests.replaceLinksForPurchaseOrder(first.po_number, [{
      poNumber: first.po_number, poItemNo: 1, prId: item.prId, prItemId: item.prItemId,
      quantity: 1.25, createdAt: new Date().toISOString(), createdBy: actor,
    }]);
    const [linked] = await db.txQuery('select link_id, quantity, created_by from aic.purchase_request_links where po_number = $1', [first.po_number]);
    assert.ok(linked.link_id);
    assert.equal(Number(linked.quantity), 1.25);
    assert.equal(linked.created_by, actor);
    await purchaseRequests.renameLinksPurchaseOrder(first.po_number, second.po_number);
    const [renamed] = await db.txQuery('select po_number from aic.purchase_request_links where link_id = $1', [linked.link_id]);
    assert.equal(renamed.po_number, second.po_number);
    await purchaseRequests.replaceLinksForPurchaseOrder(second.po_number, []);
    const [removed] = await db.txQuery('select count(*)::int count from aic.purchase_request_links where link_id = $1', [linked.link_id]);
    assert.equal(removed.count, 0);
  })],
  ['no leftover delivery receipt rows', async () => {
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.delivery_receipts where source_row is null');
    assert.equal(count, 0);
  }],
]).then(() => closePool(), async (error) => { await closePool(); throw error; });
