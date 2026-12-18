/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database. */
// Mirror change capture (plan 2026-12-18-sheets-mirror Task 2). Every write runs in a transaction that is rolled back.
//   node --env-file=.env.local scripts/test-mirror-capture.cjs
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) { console.log('SKIP mirror-capture: no STAGING_APP_DATABASE_URL'); process.exit(0); }
const h = createHarness();
const db = h.load('src/lib/db/postgres.ts');
const registry = h.load('src/lib/mirror/registry.ts');
const ROLLBACK = new Error('rollback test transaction');
const ACTOR = 'test:mirror-capture';
const P = 'zz-mirror-test-';

/** Runs `work` in a transaction and always rolls it back. */
async function scratch(work) {
  await assert.rejects(db.inTransaction(ACTOR, async () => { await work(); throw ROLLBACK; }), (e) => e === ROLLBACK);
}
const dirty = async (tab) => (await db.txQuery('select key from aic.mirror_dirty where tab = $1 and key like $2 order by key', [tab, `${P}%`])).map((r) => r.key);
const put = (code) => db.txQuery("insert into aic.miscellaneous (code, description) values ($1, 'x')", [code]);

run('mirror-capture', [
  ['an insert marks the key', () => scratch(async () => {
    await put(`${P}a`);
    assert.deepEqual(await dirty('Miscellaneous'), [`${P}a`]);
  })],
  ['an update marks the key once', () => scratch(async () => {
    await put(`${P}a`);
    await db.txQuery("update aic.miscellaneous set description = 'y' where code = $1", [`${P}a`]);
    await db.txQuery("update aic.miscellaneous set description = 'z' where code = $1", [`${P}a`]);
    assert.deepEqual(await dirty('Miscellaneous'), [`${P}a`]);
  })],
  ['a delete marks the key', () => scratch(async () => {
    await put(`${P}a`);
    await db.txQuery('delete from aic.mirror_dirty where tab = $1 and key like $2', ['Miscellaneous', `${P}%`]);
    await db.txQuery('delete from aic.miscellaneous where code = $1', [`${P}a`]);
    assert.deepEqual(await dirty('Miscellaneous'), [`${P}a`]);
  })],
  ['a key change marks both keys', () => scratch(async () => {
    await put(`${P}a`);
    await db.txQuery('delete from aic.mirror_dirty where tab = $1 and key like $2', ['Miscellaneous', `${P}%`]);
    await db.txQuery('update aic.miscellaneous set code = $2 where code = $1', [`${P}a`, `${P}b`]);
    assert.deepEqual(await dirty('Miscellaneous'), [`${P}a`, `${P}b`]);
  })],
  ['a rolled-back save leaves no dirty key', async () => {
    await scratch(() => put(`${P}a`));
    const rows = await db.dbQuery('select key from aic.mirror_dirty where tab = $1 and key like $2', ['Miscellaneous', `${P}%`]);
    assert.deepEqual(rows, []);
  }],
  ['a table without a primary key column is keyed by id', async () => {
    const tab = registry.mirrorTab('ServiceInvoiceItems');
    assert.equal(tab.keyColumn, 'id');
  }],
  // Final review I7 / C2: a tracker's document is queued at save time, by the child rows too, even when a child is deleted alone.
  ['a saved proforma queues its tracker document', () => scratch(async () => {
    await db.txQuery("insert into aic.proforma_invoices (id) values ($1)", [`${P}pfi`]);
    const rows = await db.txQuery("select key from aic.mirror_dirty where tab = 'Tracker:ProformaInvoices' and key = $1", [`${P}pfi`]);
    assert.equal(rows.length, 1);
  })],
  ['deleting a service invoice item on its own queues the invoice for the tracker', () => scratch(async () => {
    const [item] = await db.txQuery('select id, invoice_no from aic.service_invoice_items limit 1');
    await db.txQuery("delete from aic.mirror_dirty where tab like 'Tracker:%'");
    await db.txQuery('delete from aic.service_invoice_items where id = $1', [item.id]);
    const rows = await db.txQuery("select key from aic.mirror_dirty where tab = 'Tracker:ServiceInvoices' and key = $1", [item.invoice_no]);
    assert.equal(rows.length, 1);
  })],
  ['every mirrored table has an aic.mirror_mark trigger', async () => {
    const rows = await db.dbQuery(`select c.relname as t from pg_trigger g join pg_class c on c.oid = g.tgrelid
      join pg_namespace n on n.oid = c.relnamespace join pg_proc p on p.oid = g.tgfoid
      where n.nspname = 'aic' and p.proname = 'mirror_mark' and not g.tgisinternal`);
    const have = new Set(rows.map((r) => r.t));
    const missing = registry.mirrorTabs().filter((t) => !have.has(t.table.replace(/^aic\./, ''))).map((t) => t.tab);
    assert.deepEqual(missing, [], `no trigger on: ${missing.join(', ')}`);
  }],
  ['every schema-map table is mirrored or explicitly skipped', async () => {
    const { TABLES } = await import('file://' + process.cwd().replace(/\\/g, '/') + '/scripts/migration/schema-map.mjs');
    const mirrored = new Set(registry.mirrorTabs().map((t) => t.tab));
    const loose = TABLES.map((t) => t.tab).filter((tab) => !mirrored.has(tab) && !registry.SKIPPED_TABS.includes(tab));
    assert.deepEqual(loose, [], `neither mirrored nor skipped: ${loose.join(', ')}`);
  }],
]).finally(closePool);
