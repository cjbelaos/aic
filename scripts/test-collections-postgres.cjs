/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test. */
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Staging database configuration required.');
const harness = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = harness.load('src/lib/db/postgres.ts');
const collections = harness.load('src/lib/collectionSheets.ts');
const actor = 'test:collections';
const rollback = new Error('rollback');

async function inRolledBack(work) {
  await assert.rejects(db.inTransaction(actor, async () => {
    await work();
    throw rollback;
  }), error => error === rollback || (() => { throw error; })());
}

run('collections-postgres', [
  ['collection reads PostgreSQL', async () => {
    const [scheduled, history] = await Promise.all([
      db.dbQuery("select count(*)::int count from aic.scheduled_collections where coalesce(status,'') <> 'COMPLETED' and company_id is not null"),
      db.dbQuery('select count(*)::int count from aic.collection_history'),
    ]);
    assert.equal((await collections.getScheduledCollections()).length, scheduled[0].count);
    assert.equal((await collections.getCollectionHistory()).length, history[0].count);
  }],
  ['scheduled create status delete and history roll back', () => inRolledBack(async () => {
    const company = await db.txQuery('select company_id from aic.companies where company_id is not null order by source_row limit 1');
    assert.ok(company[0]);
    const created = await collections.addScheduledCollection({
      companyId: company[0].company_id,
      scheduledDate: '2026-12-01',
      notes: 'test rollback',
    });
    assert.match(created.id, /^sched_/);
    const [scheduled] = await db.txQuery('select id, status, notes, updated_by from aic.scheduled_collections where id = $1', [created.id]);
    assert.equal(scheduled.status, 'PENDING');
    assert.equal(scheduled.notes, 'test rollback');
    assert.equal(scheduled.updated_by, actor);

    await collections.updateScheduledStatus(created.id, 'COMPLETED');
    const [updated] = await db.txQuery('select status, updated_by from aic.scheduled_collections where id = $1', [created.id]);
    assert.equal(updated.status, 'COMPLETED');
    assert.equal(updated.updated_by, actor);

    const logged = await collections.logCollectionToSheets({
      scheduledCollectionId: created.id,
      companyId: company[0].company_id,
      description: 'test collection',
      amountCollected: 125.50,
      collectedDate: '2026-12-01',
    });
    const [history] = await db.txQuery('select amount_collected, collected_date::text, updated_by from aic.collection_history where collection_id = $1', [logged.collectionId]);
    assert.equal(Number(history.amount_collected), 125.5);
    assert.equal(history.collected_date, '2026-12-01');
    assert.equal(history.updated_by, actor);

    await collections.deleteScheduledCollectionFromSheets(created.id);
    const [removed] = await db.txQuery('select count(*)::int count from aic.scheduled_collections where id = $1', [created.id]);
    assert.equal(removed.count, 0);
  })],
  ['no leftover delivery receipt rows', async () => {
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.delivery_receipts where source_row is null');
    assert.equal(count, 0);
  }],
]).then(
  () => closePool(),
  async (error) => { await closePool(); throw error; },
);
