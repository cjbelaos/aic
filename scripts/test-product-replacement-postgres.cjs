/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database. */
// Inactive-product replacement on PostgreSQL. The apply runs inside a transaction that is rolled back.
//   node --env-file=.env.local scripts/test-product-replacement-postgres.cjs
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) { console.log('SKIP product-replacement-postgres: no STAGING_APP_DATABASE_URL'); process.exit(0); }
const h = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = h.load('src/lib/db/postgres.ts');
const service = h.load('src/lib/productReplacement/service.ts');
const ACTOR = 'test:product-replacement';
const ROLLBACK = new Error('rollback');
const rolledBack = async (fn) => {
  try { await db.inTransaction(ACTOR, async () => { await fn(); throw ROLLBACK; }); }
  catch (e) { if (e !== ROLLBACK) throw e; return; }
  throw new Error('transaction was not rolled back');
};

let usage; let target;
run('product-replacement-postgres', [
  ['bell list reads from the database', async () => {
    const usages = await service.getInactiveProductUsages();
    usage = usages.find((u) => u.documentType === 'contractItem') ?? usages[0];
    assert.ok(usage, 'staging has an inactive product still in use');
    const [t] = await db.dbQuery("select product_id from aic.products where status = 'active' and product_id <> $1 order by source_row limit 1", [usage.productId]);
    target = t.product_id;
  }],
  ['preview plans changes without writing', async () => {
    const plan = await service.previewReplacement(usage.productId, target, ACTOR);
    assert.ok(plan.changes.length + plan.conflicts.length + plan.skipped.length > 0);
  }],
  ['apply swaps the product, deactivates the duplicate and audits it; rolled back', async () => {
    const before = await db.dbQuery('select count(*)::int n from aic.product_replacements');
    await rolledBack(async () => {
      const result = await service.applyReplacement(usage.productId, target, ACTOR);
      assert.equal(result.status, 'completed', JSON.stringify(result));
      const [row] = await db.txQuery('select status, from_product_id, to_product_id, actor from aic.product_replacements where replacement_id = $1', [result.replacementId]);
      assert.deepEqual(row, { status: 'completed', from_product_id: usage.productId, to_product_id: target, actor: ACTOR });
      const rows = await db.txQuery('select count(*)::int n from aic.product_replacement_rows where replacement_id = $1', [result.replacementId]);
      assert.ok(rows[0].n >= 1, 'audit rows written');
      const left = await service.getInactiveProductUsages();
      assert.ok(!left.some((u) => u.productId === usage.productId && u.documentId === usage.documentId), 'usage no longer listed');
    });
    const after = await db.dbQuery('select count(*)::int n from aic.product_replacements');
    assert.equal(after[0].n, before[0].n, 'nothing persisted');
  }],
  ['a stale edit is refused and nothing is written', async () => {
    const sheets = h.load('src/lib/productReplacement/sheets.ts');
    const [item] = await db.dbQuery('select source_row from aic.contract_items order by source_row limit 1');
    assert.ok(item);
    await rolledBack(async () => {
      await assert.rejects(sheets.applyCellEdits([{ sheet: 'ContractItems', rowNumber: 2, column: 'C', oldValue: 'NOT-THE-VALUE', newValue: 'x' }]), /changed since the preview/);
    });
  }],
]).finally?.(() => {});
