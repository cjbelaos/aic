/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database and an in-memory workbook. */
// Mirror worker cycle (plan 2026-12-18-sheets-mirror Task 5). Uses the Miscellaneous tab on staging with
// rows keyed "zz-mirror-worker-*"; every row and note it makes is removed in finally.
//   node --env-file=.env.local scripts/test-mirror-worker.cjs
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');
const { createFakeSheets } = require('./lib/fake-sheets.cjs');

if (!usePostgresStaging()) { console.log('SKIP mirror-worker: no STAGING_APP_DATABASE_URL'); process.exit(0); }
process.env.GOOGLE_SHEET_ID_DATABASE = 'fake-database'; // never the live ID: the fake workbook is in memory
const h = createHarness();
const db = h.load('src/lib/db/postgres.ts');
const plan = h.load('src/lib/mirror/plan.ts');
const { renderAll } = h.load('src/lib/mirror/render.ts');
const { runMirrorCycle } = h.load('src/lib/mirror/worker.ts');
const { SHEET_COLUMNS } = h.load('src/lib/db/sheetColumns.generated.ts');

const TAB = 'Miscellaneous';
const ID = 'fake-database';
const P = 'zz-mirror-worker-';
const ACTOR = 'test:mirror-worker';
const q = (sql, params) => db.dbQuery(sql, params);
const write = (sql, params) => db.inTransaction(ACTOR, () => db.txQuery(sql, params));

const fake = createFakeSheets(plan, { headers: { [TAB]: SHEET_COLUMNS[TAB].headers } });
const cycle = (extra = {}) => runMirrorCycle({ tabs: [TAB], io: fake.io, ...extra });
const sheetKeys = () => fake.rows(ID, TAB).slice(1).map((r) => r[0]);

/** Makes the fake sheet and the row map agree with the database as a finished seed would, with no pending keys. */
async function reset() {
  await write('delete from aic.miscellaneous where code like $1', [`${P}%`]);
  await write('delete from aic.mirror_dirty where tab = $1', [TAB]);
  await write('delete from aic.mirror_rows where tab = $1', [TAB]);
  await write('delete from aic.mirror_state where tab = $1', [TAB]);
  const all = await renderAll(TAB);
  fake.seed(ID, TAB, [SHEET_COLUMNS[TAB].headers, ...all.map((r) => r.values)]);
  if (all.length) await write('insert into aic.mirror_rows (tab, key, row_number) select $1, k, r from unnest($2::text[], $3::int[]) as t(k, r)', [TAB, all.map((r) => r.key), all.map((_, i) => i + 2)]);
  fake.clearBatches();
}
async function cleanup() {
  await write('delete from aic.miscellaneous where code like $1', [`${P}%`]);
  await write('delete from aic.mirror_dirty where tab = $1', [TAB]);
  await write('delete from aic.mirror_rows where tab = $1', [TAB]);
  await write('delete from aic.mirror_state where tab = $1', [TAB]);
}
const pending = async () => Number((await q('select count(*) as n from aic.mirror_dirty where tab = $1', [TAB]))[0].n);
const rowMap = async () => new Map((await q('select key, row_number from aic.mirror_rows where tab = $1', [TAB])).map((r) => [r.key, r.row_number]));

(async () => {
  await cleanup();
  await run('mirror-worker', [
    ['a saved record is written to its row and its key is cleared', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'first')", [`${P}1`]);
      assert.equal(await pending(), 1);
      const report = await cycle();
      assert.deepEqual([report.tabs[TAB].appended, report.tabs[TAB].updated], [1, 0]);
      assert.ok(sheetKeys().includes(`${P}1`));
      assert.equal(await pending(), 0);
      const rows = await rowMap();
      assert.equal(fake.rows(ID, TAB)[rows.get(`${P}1`) - 1][0], `${P}1`);
      await write("update aic.miscellaneous set description = 'second' where code = $1", [`${P}1`]);
      await cycle();
      assert.equal(fake.rows(ID, TAB)[rows.get(`${P}1`) - 1][1], 'second');
    }],
    ['a deleted record deletes its row and the rows below shift up', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'a'), ($2, 'b')", [`${P}a`, `${P}b`]);
      await cycle();
      const before = await rowMap();
      await write('delete from aic.miscellaneous where code = $1', [`${P}a`]);
      await cycle();
      const after = await rowMap();
      assert.ok(!sheetKeys().includes(`${P}a`) && !after.has(`${P}a`));
      assert.equal(after.get(`${P}b`), before.get(`${P}b`) - 1);
      assert.equal(fake.rows(ID, TAB)[after.get(`${P}b`) - 1][0], `${P}b`);
    }],
    ['a record created and deleted in one cycle writes nothing', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'x')", [`${P}ghost`]);
      await write('delete from aic.miscellaneous where code = $1', [`${P}ghost`]);
      await cycle();
      assert.equal(fake.batches.length, 0);
      assert.equal(await pending(), 0);
    }],
    ['two saves of one record in a cycle write the latest values once', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'one')", [`${P}1`]);
      await write("update aic.miscellaneous set description = 'two' where code = $1", [`${P}1`]);
      await cycle();
      assert.equal(fake.batches.length, 1);
      assert.deepEqual(fake.rows(ID, TAB).find((r) => r[0] === `${P}1`), [`${P}1`, 'two']);
    }],
    ['a rolled-back save writes nothing', async () => {
      await reset();
      const stop = new Error('rollback');
      await assert.rejects(db.inTransaction(ACTOR, async () => {
        await db.txQuery("insert into aic.miscellaneous (code, description) values ($1, 'x')", [`${P}rb`]);
        throw stop;
      }), (e) => e === stop);
      const report = await cycle();
      assert.equal(fake.batches.length, 0);
      assert.deepEqual(report.tabs, {});
    }],
    ['a 1,200-record change takes three cycles of 500 and leaves no key behind', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) select $1 || lpad(g::text, 5, '0'), 'bulk' from generate_series(1, 1200) g", [`${P}bulk-`]);
      assert.equal(await pending(), 1200);
      const sizes = [];
      for (let i = 0; i < 3; i++) { const r = await cycle({ maxRows: 500 }); sizes.push(r.tabs[TAB].appended); }
      assert.deepEqual(sizes, [500, 500, 200]);
      assert.equal(await pending(), 0);
      const rows = await rowMap();
      assert.equal(new Set(rows.values()).size, rows.size); // no two records on one row
      assert.equal(sheetKeys().filter((k) => k.startsWith(`${P}bulk-`)).length, 1200);
    }],
    ['when Sheets fails every key stays, the error is recorded and the next attempt is delayed; a later good cycle writes them', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'x'), ($2, 'y')", [`${P}f1`, `${P}f2`]);
      fake.failNext(new Error('Sheets is down'));
      const bad = await cycle();
      assert.match(bad.tabs[TAB].error, /Sheets is down/);
      assert.equal(await pending(), 2);
      const [state] = await q('select attempts, last_error, next_attempt_at > now() as later from aic.mirror_state where tab = $1', [TAB]);
      assert.deepEqual([state.attempts, state.later], [1, true]);
      assert.match(state.last_error, /Sheets is down/);
      const waiting = await cycle(); // no new attempt before the delay is over
      assert.equal(waiting.tabs[TAB].waiting, true);
      assert.equal(fake.batches.length, 0);
      await cycle({ force: true });
      assert.equal(await pending(), 0);
      assert.ok(sheetKeys().includes(`${P}f1`) && sheetKeys().includes(`${P}f2`));
      const [after] = await q('select attempts, last_error from aic.mirror_state where tab = $1', [TAB]);
      assert.deepEqual([after.attempts, after.last_error], [0, null]);
    }],
    ['the delay grows with each failure and stops at 60 minutes', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'x')", [`${P}g1`]);
      const minutes = async () => Number((await q("select extract(epoch from (next_attempt_at - now())) / 60 as m from aic.mirror_state where tab = $1", [TAB]))[0].m);
      fake.failNext(new Error('down')); await cycle();
      assert.ok(Math.abs(await minutes() - 2) < 0.5);
      fake.failNext(new Error('down')); await cycle({ force: true });
      assert.ok(Math.abs(await minutes() - 4) < 0.5);
      await write('update aic.mirror_state set attempts = 20 where tab = $1', [TAB]);
      fake.failNext(new Error('down')); await cycle({ force: true });
      assert.ok(Math.abs(await minutes() - 60) < 0.5);
    }],
    ['a tab whose Sheet has rows but no seeded row positions is refused, not overwritten', async () => {
      await reset();
      await write('delete from aic.mirror_rows where tab = $1', [TAB]);
      await write("insert into aic.miscellaneous (code, description) values ($1, 'x')", [`${P}u1`]);
      const report = await cycle();
      assert.match(report.tabs[TAB].error, /not seeded/);
      assert.equal(fake.batches.length, 0);
      assert.equal(await pending() > 0, true);
    }],
    ['two cycles at once: one runs and the other returns immediately', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'x')", [`${P}c1`]);
      fake.setDelay(300);
      const [a, b] = await Promise.all([cycle(), cycle()]);
      fake.setDelay(0);
      const ran = [a, b].filter((r) => !r.skipped);
      assert.equal(ran.length, 1);
      assert.equal(ran[0].tabs[TAB].appended, 1);
      assert.equal(fake.batches.length, 1);
    }],
    ['a save made while the batch is being written stays dirty', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'x')", [`${P}r1`]);
      fake.onNextApply(() => write("update aic.miscellaneous set description = 'later' where code = $1", [`${P}r1`]));
      await cycle();
      assert.equal(await pending(), 1);
      await cycle();
      assert.equal(await pending(), 0);
      assert.deepEqual(fake.rows(ID, TAB).find((r) => r[0] === `${P}r1`), [`${P}r1`, 'later']);
    }],
  ]).finally(async () => { await cleanup(); await closePool(); });
})();
