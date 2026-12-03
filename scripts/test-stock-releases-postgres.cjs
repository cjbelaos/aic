/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test. */
// Stock releases on PostgreSQL. Writes run inside a transaction that is rolled back.
//   node --env-file=.env.local scripts/test-stock-releases-postgres.cjs
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Staging database configuration required.');
const h = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = h.load('src/lib/db/postgres.ts');
const releases = h.load('src/lib/inventory/releaseSheets.ts');
const movements = h.load('src/lib/inventory/sheets.ts');
const service = h.load('src/lib/inventory/releaseService.ts');
const inventory = h.load('src/lib/inventory/service.ts');
const domain = h.load('src/lib/inventory/domain.ts');
const ACTOR = 'test:stock-releases';
const ROLLBACK = new Error('rollback');
const rolledBack = async (fn) => {
  try { await db.inTransaction(ACTOR, async () => { await fn(); throw ROLLBACK; }); }
  catch (e) { if (e !== ROLLBACK) throw e; return; }
  throw new Error('transaction was not rolled back');
};
const counts = async () => (await db.dbQuery(
  'select (select count(*)::int from aic.stock_releases) releases, (select count(*)::int from aic.stock_movements) movements',
))[0];

let before;
run('stock-releases-postgres', [
  ['release list reads from the database', async () => {
    before = await counts();
    assert.equal((await releases.listReleases()).length, before.releases);
  }],
  ['create and cancel a release through the service; rolled back', () => rolledBack(async () => {
    const { balances, tracked } = await inventory.loadBalances();
    const stock = [...balances.values()].find((b) => b.onHand >= 1 && tracked.has(b.productId));
    assert.ok(stock, 'staging has a tracked product with stock on hand');
    const [warehouse] = await db.txQuery('select active from aic.warehouses where warehouse_id = $1', [stock.warehouseId]);
    assert.equal(warehouse.active, true, 'its warehouse is active');
    const [user] = await db.txQuery('select user_id, full_name from aic.users where full_name is not null order by source_row limit 1');
    const [dr] = (await service.listReleaseDrs()).filter((d) => domain.isOfferableDr(d.status));
    const date = domain.manilaToday();

    const input = {
      date, warehouseId: stock.warehouseId, technicianUserId: user.user_id, purpose: 'Repair',
      companyId: '', drNumber: dr.drNumber, note: 'test rollback', items: [{ productId: stock.productId, qty: 1 }],
    };
    const { release } = await service.createRelease(input, { userId: ACTOR, level: 'manage' });
    const stored = (await releases.listReleases()).find((r) => r.releaseId === release.releaseId);
    assert.ok(stored, 'the release reads back');
    assert.match(stored.releaseId, /^RLS-/);
    assert.match(stored.releaseNo, new RegExp(`^REL-${date.slice(0, 4)}-\\d{4}$`));
    assert.deepEqual(
      { ...stored, createdAt: '' },
      {
        releaseId: release.releaseId, releaseNo: release.releaseNo, date, warehouseId: stock.warehouseId,
        technicianUserId: user.user_id, technicianName: user.full_name.trim(), purpose: 'Repair',
        companyId: dr.forCompanyId || dr.companyId, drNumber: dr.drNumber, note: 'test rollback',
        status: 'released', createdBy: ACTOR, createdAt: '',
      },
    );
    assert.match(stored.createdAt, /^\d{4}-\d{2}-\d{2}T/);
    const lines = async () => (await movements.listMovements()).filter((m) => m.sourceId === release.releaseId);
    const written = await lines();
    assert.equal(written.length, 1);
    assert.deepEqual([written[0].sourceType, written[0].type, written[0].qty, written[0].status], ['RELEASE', 'RELEASE', -1, 'active']);

    const cancelled = await service.cancelRelease(release.releaseId, { userId: ACTOR, level: 'manage' });
    assert.equal(cancelled.status, 'cancelled');
    assert.deepEqual((await lines()).map((m) => m.status), ['void']);
    const [header] = await db.txQuery('select status, created_by, updated_by from aic.stock_releases where release_id = $1', [release.releaseId]);
    assert.deepEqual(header, { status: 'cancelled', created_by: ACTOR, updated_by: ACTOR });
  })],
  ['cancelling an unknown release is refused', () => rolledBack(async () => {
    await assert.rejects(releases.setReleaseStatus('RLS-DOES-NOT-EXIST', 'cancelled', ACTOR), /was not found/);
  })],
  ['nothing persisted', async () => {
    assert.deepEqual(await counts(), before);
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.delivery_receipts where source_row is null');
    assert.equal(count, 0);
  }],
]).then(
  () => closePool(),
  async (error) => { await closePool(); throw error; },
);
