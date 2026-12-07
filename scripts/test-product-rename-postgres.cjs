/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database. */
// Bulk product rename on PostgreSQL (invoices plan, Task 11). Every case runs in a rolled-back transaction.
// The harness refuses Google, so a passing apply also proves no tracker is resynced.
//   node --env-file=C:/Users/chris/aic/.env.local scripts/test-product-rename-postgres.cjs
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) { console.log('SKIP product-rename-postgres: no STAGING_APP_DATABASE_URL'); process.exit(0); }
const h = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) } });
const db = h.load('src/lib/db/postgres.ts');
const renameService = h.load('src/lib/productRename/service.ts');
const renameSheets = h.load('src/lib/productRename/sheets.ts');
const proformaService = h.load('src/lib/proforma/service.ts');
const { defaultProformaItems } = h.load('src/lib/proforma/domain.ts');
const salesOrderRepository = h.load('src/lib/salesOrders/repository.ts');
const ACTOR = 'test:product-rename';
const ROLLBACK = new Error('rollback');
const inRolledBack = (fn) => async () => {
  try { await db.inTransaction(ACTOR, async () => { await fn(); throw ROLLBACK; }); }
  catch (e) { if (e !== ROLLBACK) throw e; return; }
  throw new Error('transaction was not rolled back');
};
const q = (sql, params) => db.txQuery(sql, params);
const NEW_NAME = 'TEST RENAMED PRODUCT';

let fx;
const listText = () => `${fx.product.product_code}\t${NEW_NAME}`;
const request = () => ({ text: listText(), confirmStock: [fx.product.product_code] });
let classify;

async function loadFixture() {
  classify = h.load('src/lib/productRename/classify.ts');
  const [product] = await db.dbQuery(`select product_id, product_code, product_name from aic.products p where product_id = 'PROD-000074' and status = 'active'`);
  assert.ok(product, 'fixture product PROD-000074 is missing');
  const [order] = await db.dbQuery(`select s.sales_order_id from aic.sales_order_items s join aic.sales_orders so using (sales_order_id)
    where s.product_id = $1 and so.order_status = 'CONFIRMED' and so.grand_total between 1000 and 100000
      and upper(s.product_name_snapshot) = upper($2)
      and not exists (select 1 from aic.proforma_invoices f where f.sales_order_id = s.sales_order_id)
    order by so.source_row desc limit 1`, [product.product_id, product.product_name]);
  assert.ok(order, 'no confirmed Sales Order holding the fixture product');
  const [user] = await db.dbQuery("select user_id from aic.users where coalesce(full_name, '') <> '' order by source_row limit 1");
  fx = { product, order, userId: user.user_id };
}

/** An issued proforma on the fixture's Sales Order, so its lines carry the old name. */
async function issueProforma() {
  const items = defaultProformaItems(await salesOrderRepository.readSalesOrderItems(fx.order.sales_order_id));
  const actor = { userId: fx.userId, fullName: 'Rename Tester' };
  const id = `test-ren-${randomUUID()}`;
  await proformaService.saveProforma({ id, expectedVersion: 0, salesOrderId: fx.order.sales_order_id, date: '2026-12-07', drNo: '', notes: '', remarks: '', items }, actor, false);
  return proformaService.changeProforma(id, 'issue', 1, actor, undefined, false);
}
const productName = async () => (await q('select product_name from aic.products where product_id = $1', [fx.product.product_id]))[0].product_name;
const counts = async () => ({
  dr: (await q(`select count(*)::int n from aic.delivery_receipt_items where product_id = $1 and upper(description_snapshot) = upper($2)`, [fx.product.product_id, fx.product.product_name]))[0].n,
  drNew: (await q(`select count(*)::int n from aic.delivery_receipt_items where product_id = $1 and description_snapshot = $2`, [fx.product.product_id, NEW_NAME]))[0].n,
  soNew: (await q(`select count(*)::int n from aic.sales_order_items where product_id = $1 and product_name_snapshot = $2`, [fx.product.product_id, NEW_NAME]))[0].n,
  runs: (await q('select count(*)::int n from aic.product_renames'))[0].n,
  rows: (await q('select count(*)::int n from aic.product_rename_rows'))[0].n,
});

run('product-rename-postgres', [
  ['setup', loadFixture],
  ['preview reads from the database and writes nothing', inRolledBack(async () => {
    await issueProforma();
    const before = await counts();
    const plan = await renameService.previewRename(classify.rowsFromRequest(request()));
    assert.equal(plan.rows.length, 1);
    assert.equal(plan.rows[0].status, 'ok', plan.rows[0].reason);
    const kinds = new Set(plan.rows[0].changes.map((c) => c.kind));
    for (const kind of ['deliveryItem', 'salesOrderItem', 'proformaItem']) assert.ok(kinds.has(kind), `the plan has no ${kind}`);
    assert.deepEqual(await counts(), before);
    assert.equal(await productName(), fx.product.product_name);
  })],
  ['apply renames document lines, Sales Order lines, issued proforma lines, then the product', inRolledBack(async () => {
    const issued = await issueProforma();
    const before = await counts();
    assert.ok(before.dr > 0, 'the fixture product has delivery lines');
    const result = await renameService.applyRename(classify.rowsFromRequest(request()), ACTOR);
    assert.deepEqual([result.status, result.renamed, result.failures], ['completed', 1, []]);
    assert.equal(await productName(), NEW_NAME);
    const after = await counts();
    assert.equal(after.dr, 0, 'delivery lines still carry the old name');
    assert.equal(after.drNew, before.dr + before.drNew);
    assert.ok(after.soNew > 0, 'Sales Order lines were not renamed');
    const [proforma] = await q('select items_json from aic.proforma_invoices where id = $1', [issued.id]);
    const lines = typeof proforma.items_json === 'string' ? JSON.parse(proforma.items_json) : proforma.items_json;
    assert.ok(lines.some((line) => line.productName === NEW_NAME), 'issued proforma lines were not renamed');
    assert.equal((await q('select version from aic.proforma_invoices where id = $1', [issued.id]))[0].version, issued.version, 'a rename keeps the proforma version');
  })],
  ['audit rows record every change', inRolledBack(async () => {
    await issueProforma();
    const before = await counts();
    const result = await renameService.applyRename(classify.rowsFromRequest(request()), ACTOR);
    const after = await counts();
    assert.equal(after.runs, before.runs + 1);
    const [run1] = await q('select status, product_count, finished_at, actor from aic.product_renames where rename_id = $1', [result.renameId]);
    assert.deepEqual([run1.status, run1.product_count, run1.actor], ['completed', 1, ACTOR]);
    assert.ok(run1.finished_at);
    const audited = await q('select sheet_name, column_name, old_value, new_value from aic.product_rename_rows where rename_id = $1', [result.renameId]);
    assert.ok(audited.length > 0 && after.rows === before.rows + audited.length);
    assert.ok(audited.every((row) => row.new_value === NEW_NAME));
    for (const sheet of ['Products', 'DeliveryReceiptItems', 'SalesOrderItems', 'ProformaInvoices']) assert.ok(audited.some((row) => row.sheet_name === sheet), `no audit row for ${sheet}`);
    const planned = await renameService.previewRename(classify.rowsFromRequest(request()));
    assert.equal(planned.rows[0].status, 'noop', 'the rename left nothing to do');
  })],
  ['status is completed although no tracker was resynced', inRolledBack(async () => {
    assert.equal(await renameSheets.resyncSalesOrderTracker(fx.order.sales_order_id), undefined);
    const result = await renameService.applyRename(classify.rowsFromRequest(request()), ACTOR);
    assert.equal(result.status, 'completed');
    assert.deepEqual(result.failures, []);
  })],
  ['a line changed since preview is skipped and the product keeps its old name', inRolledBack(async () => {
    const original = renameSheets.readRenameSnapshot;
    const [line] = await q(`select id from aic.delivery_receipt_items where product_id = $1 and upper(description_snapshot) = upper($2) order by id limit 1`, [fx.product.product_id, fx.product.product_name]);
    try {
      // Another user edits one delivery line right after the snapshot is read.
      renameSheets.readRenameSnapshot = async () => {
        const snapshot = await original();
        await q('update aic.delivery_receipt_items set description_snapshot = $2 where id = $1', [line.id, 'EDITED BY SOMEONE ELSE']);
        return snapshot;
      };
      const result = await renameService.applyRename(classify.rowsFromRequest(request()), ACTOR);
      assert.equal(result.status, 'partial');
      assert.match(result.failures.join(' '), /changed while renaming/);
      assert.equal(await productName(), fx.product.product_name, 'the product must keep its old name');
      assert.equal((await q('select description_snapshot from aic.delivery_receipt_items where id = $1', [line.id]))[0].description_snapshot, 'EDITED BY SOMEONE ELSE');
    } finally { renameSheets.readRenameSnapshot = original; }
  })],
  ['running the same list again finishes the job', inRolledBack(async () => {
    const original = renameSheets.readRenameSnapshot;
    const [line] = await q(`select id from aic.delivery_receipt_items where product_id = $1 and upper(description_snapshot) = upper($2) order by id limit 1`, [fx.product.product_id, fx.product.product_name]);
    try {
      renameSheets.readRenameSnapshot = async () => {
        const snapshot = await original();
        await q('update aic.delivery_receipt_items set description_snapshot = $2 where id = $1', [line.id, 'EDITED BY SOMEONE ELSE']);
        return snapshot;
      };
      assert.equal((await renameService.applyRename(classify.rowsFromRequest(request()), ACTOR)).status, 'partial');
    } finally { renameSheets.readRenameSnapshot = original; }
    const again = await renameService.applyRename(classify.rowsFromRequest(request()), ACTOR);
    assert.deepEqual([again.status, again.renamed, again.failures], ['completed', 1, []]);
    assert.equal(await productName(), NEW_NAME);
    assert.equal((await counts()).dr, 0);
  })],
  ['a Sales Order that fails keeps the product on its old name; the other changes stay', inRolledBack(async () => {
    const original = renameSheets.applySalesOrderRename;
    try {
      renameSheets.applySalesOrderRename = async () => { throw new Error('version conflict'); };
      const result = await renameService.applyRename(classify.rowsFromRequest(request()), ACTOR);
      assert.equal(result.status, 'partial');
      assert.match(result.failures.join(' '), /not renamed: version conflict/);
      assert.equal(await productName(), fx.product.product_name);
      assert.equal((await counts()).dr, 0, 'the delivery lines stay renamed');
      const [run1] = await q('select status, error from aic.product_renames where rename_id = $1', [result.renameId]);
      assert.equal(run1.status, 'partial');
      assert.match(run1.error, /version conflict/);
    } finally { renameSheets.applySalesOrderRename = original; }
    assert.equal((await renameService.applyRename(classify.rowsFromRequest(request()), ACTOR)).status, 'completed');
    assert.equal(await productName(), NEW_NAME);
  })],
]).finally(closePool);
