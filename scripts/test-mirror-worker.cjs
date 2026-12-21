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

const PFI = 'ProformaInvoices';
const fake = createFakeSheets(plan, { headers: { [TAB]: SHEET_COLUMNS[TAB].headers, [PFI]: SHEET_COLUMNS[PFI].headers } });
const cycle = (extra = {}) => runMirrorCycle({ tabs: [TAB], io: fake.io, ...extra });
const sheetKeys = () => fake.rows(ID, TAB).slice(1).map((r) => r[0]);

/** Makes the fake sheet and the row map agree with the database as a finished seed would, with no pending keys. */
async function reset(tab = TAB) {
  if (tab === PFI) {
    await write('delete from aic.proforma_invoices where id like $1', [`${P}%`]);
    await write("delete from aic.mirror_dirty where tab like 'Tracker:%'");
    await write("delete from aic.mirror_state where tab like 'Tracker:%'");
  }
  await write('delete from aic.miscellaneous where code like $1', [`${P}%`]);
  await write('delete from aic.mirror_dirty where tab = $1', [tab]);
  await write('delete from aic.mirror_rows where tab = $1', [tab]);
  await write('delete from aic.mirror_state where tab = $1', [tab]);
  const all = await renderAll(tab);
  fake.seed(ID, tab, [SHEET_COLUMNS[tab].headers, ...all.map((r) => r.values)]);
  if (all.length) await write('insert into aic.mirror_rows (tab, key, row_number) select $1, k, r from unnest($2::text[], $3::int[]) as t(k, r)', [tab, all.map((r) => r.key), all.map((_, i) => i + 2)]);
  fake.clearBatches();
}
async function cleanup() {
  await write('delete from aic.proforma_invoices where id like $1', [`${P}%`]);
  for (const t of ['aic.mirror_dirty', 'aic.mirror_rows', 'aic.mirror_state']) await write(`delete from ${t} where tab = $1 or tab like 'Tracker:%'`, [PFI]);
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
    ['a saved proforma queues its tracker, and the tracker writer runs for it once', async () => {
      await reset(PFI);
      const calls = [];
      await write("insert into aic.proforma_invoices (id) values ($1)", [`${P}pfi`]);
      const report = await runMirrorCycle({ tabs: [PFI, 'Tracker:ProformaInvoices'], io: fake.io, trackers: async (changed) => { calls.push(changed); return { failed: [] }; } });
      assert.equal(report.tabs[PFI].appended, 1);
      assert.deepEqual(calls, [{ serviceInvoices: [], salesInvoices: [], salesOrders: [], proformas: [`${P}pfi`] }]);
      assert.equal(Number((await q("select count(*) as n from aic.mirror_dirty where tab like 'Tracker:%' or tab = $1", [PFI]))[0].n), 0);
    }],
    ['a tracker failure keeps its documents queued and delays the retry', async () => {
      await reset(PFI);
      await write("insert into aic.proforma_invoices (id) values ($1)", [`${P}pfi`]);
      const only = ['Tracker:ProformaInvoices'];
      await runMirrorCycle({ tabs: [PFI], io: fake.io });
      const bad = await runMirrorCycle({ tabs: only, io: fake.io, trackers: async () => { throw new Error('tracker down'); } });
      assert.match(bad.tabs[only[0]].error, /tracker down/);
      const [state] = await q('select attempts, next_attempt_at > now() as later from aic.mirror_state where tab = $1', only);
      assert.deepEqual([state.attempts, state.later], [1, true]);
      const waiting = await runMirrorCycle({ tabs: only, io: fake.io, trackers: async () => { throw new Error('must not run'); } });
      assert.equal(waiting.tabs[only[0]].waiting, true);
      const calls = [];
      await runMirrorCycle({ tabs: only, io: fake.io, force: true, trackers: async (c) => { calls.push(c); return { failed: [] }; } });
      assert.equal(calls.length, 1);
      assert.equal(Number((await q('select count(*) as n from aic.mirror_dirty where tab = $1', only))[0].n), 0);
    }],
    // Final review C1: a retry after Google may already have applied a batch must not trust the row map.
    ['after a failed or interrupted attempt the next cycle checks the Sheet, and refuses to delete a row that now holds another record', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'a'), ($2, 'b')", [`${P}x`, `${P}y`]);
      await cycle();
      const rows = await rowMap();
      // Google applied "delete x" but the bookkeeping never ran: the Sheet no longer has x, mirror_rows still points at its row
      const grid = fake.rows(ID, TAB); grid.splice(rows.get(`${P}x`) - 1, 1); fake.seed(ID, TAB, grid);
      await write("update aic.mirror_state set last_error = 'interrupted', attempts = 1, next_attempt_at = null where tab = $1", [TAB]);
      await write('delete from aic.miscellaneous where code = $1', [`${P}x`]);
      const before = JSON.stringify(fake.rows(ID, TAB));
      fake.clearBatches();
      const report = await cycle({ force: true });
      assert.match(report.tabs[TAB].error, /differs from the row map|reconcile/i);
      assert.equal(fake.batches.length, 0);
      assert.equal(JSON.stringify(fake.rows(ID, TAB)), before);
      assert.equal(await pending() > 0, true);
    }],
    ['after a failed attempt a consistent Sheet is written normally and the error clears', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'a')", [`${P}x`]);
      await write("insert into aic.mirror_state (tab, last_error, attempts) values ($1, 'interrupted', 1) on conflict (tab) do update set last_error = 'interrupted', attempts = 1, next_attempt_at = null", [TAB]);
      const report = await cycle({ force: true });
      assert.equal(report.tabs[TAB].error, undefined);
      assert.equal(report.tabs[TAB].appended, 1);
      assert.equal((await q('select last_error from aic.mirror_state where tab = $1', [TAB]))[0].last_error, null);
    }],
    ['a batch is marked in flight in the database before Google is called', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'a')", [`${P}x`]);
      let seen = null;
      fake.onNextApply(async () => { seen = (await q('select last_error from aic.mirror_state where tab = $1', [TAB]))[0]?.last_error; });
      await cycle();
      assert.match(String(seen), /in flight/i);
      assert.equal((await q('select last_error from aic.mirror_state where tab = $1', [TAB]))[0].last_error, null);
    }],
    ['a cycle stops starting tabs after its time budget', async () => {
      await reset();
      await write("insert into aic.miscellaneous (code, description) values ($1, 'a')", [`${P}x`]);
      const report = await cycle({ budgetMs: -1 });
      assert.equal(report.partial, true);
      assert.deepEqual(report.tabs, {});
      assert.equal(await pending(), 1);
    }],
    ['a tracker document that fails stays queued while the others are cleared; a small batch is taken each cycle', async () => {
      await reset(PFI);
      const T = 'Tracker:ProformaInvoices';
      await write("insert into aic.mirror_dirty (tab, key) values ($1, 'zz-a'), ($1, 'zz-b'), ($1, 'zz-c')", [T]);
      const seen = [];
      const trackers = async (c) => { seen.push(c.proformas); return { failed: c.proformas.filter((k) => k === 'zz-b').map((key) => ({ key, error: 'row edited by hand' })) }; };
      const r1 = await runMirrorCycle({ tabs: [T], io: fake.io, trackers, trackerBatch: 2 });
      assert.deepEqual(seen[0], ['zz-a', 'zz-b']);
      assert.deepEqual((await q('select key from aic.mirror_dirty where tab = $1 order by key', [T])).map((r) => r.key), ['zz-b', 'zz-c']);
      assert.match(r1.tabs[T].error, /zz-b|hand/);
      const r2 = await runMirrorCycle({ tabs: [T], io: fake.io, trackers, trackerBatch: 2, force: true });
      assert.deepEqual(seen[1], ['zz-c', 'zz-b']); // the failed one went to the back of the queue
      assert.deepEqual((await q('select key from aic.mirror_dirty where tab = $1', [T])).map((r) => r.key), ['zz-b']);
      assert.ok(r2.tabs[T]);
    }],
    // Rehearsal finding: 9 of 25 proformas have a hand-typed tracker row. They are refused by design; that must not look like a failure.
    ['a document the tracker writer leaves alone on purpose is cleared, counted, and sets no error or retry delay', async () => {
      await reset(PFI);
      const T = 'Tracker:ProformaInvoices';
      await write("insert into aic.mirror_dirty (tab, key) values ($1, 'zz-a'), ($1, 'zz-b')", [T]);
      const trackers = async (c) => ({ leftAlone: c.proformas.filter((k) => k === 'zz-b').map((key) => ({ key, reason: 'row edited by hand' })) });
      const report = await runMirrorCycle({ tabs: [T], io: fake.io, trackers, force: true });
      assert.deepEqual([report.tabs[T].updated, report.tabs[T].leftAlone, report.tabs[T].error], [1, 1, undefined]);
      assert.equal((await q('select count(*) as n from aic.mirror_dirty where tab = $1', [T]))[0].n, '0');
      const [state] = await q('select attempts, next_attempt_at from aic.mirror_state where tab = $1', [T]);
      assert.deepEqual([state?.attempts ?? 0, state?.next_attempt_at ?? null], [0, null]);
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
