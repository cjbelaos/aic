/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test. */
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Staging database configuration required.');
const harness = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = harness.load('src/lib/db/postgres.ts');
const inventory = harness.load('src/lib/inventory/sheets.ts');
const actor = 'test:inventory';
const rollback = new Error('rollback');

async function inRolledBack(work) {
  await assert.rejects(db.inTransaction(actor, async () => {
    await work();
    throw rollback;
  }), error => error === rollback || (() => { throw error; })());
}

run('inventory-postgres', [
  ['inventory reads PostgreSQL', async () => {
    const [movements, safety, transfers, transferItems] = await Promise.all([
      db.dbQuery('select count(*)::int count from aic.stock_movements'),
      db.dbQuery('select count(*)::int count from aic.safety_stock'),
      db.dbQuery('select count(*)::int count from aic.stock_transfers'),
      db.dbQuery('select count(*)::int count from aic.stock_transfer_items'),
    ]);
    assert.equal((await inventory.listMovements()).length, movements[0].count);
    assert.equal((await inventory.listSafetyStock()).length, safety[0].count);
    assert.equal((await inventory.listTransfers()).length, transfers[0].count);
    assert.equal(transferItems[0].count >= 0, true);
  }],
  ['movement safety and transfer writes roll back', () => inRolledBack(async () => {
    const [warehouse] = await db.txQuery('select warehouse_id from aic.warehouses where warehouse_id is not null order by source_row limit 1');
    const [product] = await db.txQuery('select product_id from aic.products where product_id is not null order by source_row limit 1');
    assert.ok(warehouse && product);
    const now = new Date().toISOString();
    const created = await inventory.appendMovements([{
      date: '2026-12-01',
      warehouseId: warehouse.warehouse_id,
      productId: product.product_id,
      qty: 3,
      type: 'ADJUSTMENT',
      sourceType: 'ENTRY',
      sourceId: 'TEST',
      referenceNo: 'TEST',
      note: 'test rollback',
      status: 'active',
      createdBy: actor,
      createdAt: now,
    }]);
    assert.equal(created.length, 1);
    assert.match(created[0].movementId, /^MOV-/);
    await inventory.setMovementStatus([created[0].movementId], 'void', actor);
    const [movement] = await db.txQuery('select status, updated_by from aic.stock_movements where movement_id = $1', [created[0].movementId]);
    assert.equal(movement.status, 'void');
    assert.equal(movement.updated_by, actor);

    await inventory.upsertSafetyStock({
      warehouseId: warehouse.warehouse_id,
      productId: product.product_id,
      qty: 7,
    }, actor);
    const [safety] = await db.txQuery('select qty, updated_by from aic.safety_stock where warehouse_id = $1 and product_id = $2', [warehouse.warehouse_id, product.product_id]);
    assert.equal(Number(safety.qty), 7);
    assert.equal(safety.updated_by, actor);

    const transfer = await inventory.saveTransfer({
      date: '2026-12-01',
      fromWarehouseId: warehouse.warehouse_id,
      toWarehouseId: warehouse.warehouse_id,
      status: 'created',
      preparedBy: actor,
      note: 'test rollback',
      approvedBy: '',
      approvedAt: '',
      approvalNote: '',
      createdBy: actor,
      createdAt: now,
      items: [{ productId: product.product_id, qty: 2, serialNumbers: [] }],
    }, actor);
    assert.match(transfer.transferId, /^TRF-/);
    const [header] = await db.txQuery('select transfer_no, created_by, updated_by from aic.stock_transfers where transfer_id = $1', [transfer.transferId]);
    assert.match(header.transfer_no, /^ST-2026-/);
    assert.equal(header.created_by, actor);
    assert.equal(header.updated_by, actor);
    const [item] = await db.txQuery('select qty, transfer_id from aic.stock_transfer_items where transfer_id = $1', [transfer.transferId]);
    assert.equal(Number(item.qty), 2);
  })],
  ['no leftover delivery receipt rows', async () => {
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.delivery_receipts where source_row is null');
    assert.equal(count, 0);
  }],
]).then(
  () => closePool(),
  async (error) => { await closePool(); throw error; },
);
