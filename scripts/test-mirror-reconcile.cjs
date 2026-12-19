/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database and an in-memory workbook. */
// Mirror seed and reconcile (plan 2026-12-18-sheets-mirror Task 6). Uses the Miscellaneous (keyed) and MOA (no key column,
// one formula column) tabs; rows it adds are keyed "zz-mirror-reconcile-*" and removed in finally.
//   node --env-file=.env.local scripts/test-mirror-reconcile.cjs
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');
const { createFakeSheets } = require('./lib/fake-sheets.cjs');

if (!usePostgresStaging()) { console.log('SKIP mirror-reconcile: no STAGING_APP_DATABASE_URL'); process.exit(0); }
process.env.GOOGLE_SHEET_ID_DATABASE = 'fake-database';
const h = createHarness();
const db = h.load('src/lib/db/postgres.ts');
const plan = h.load('src/lib/mirror/plan.ts');
const { renderAll } = h.load('src/lib/mirror/render.ts');
const { reconcileTab, reconcileAll, seedRowMap, sameRow } = h.load('src/lib/mirror/reconcile.ts');
const { SHEET_COLUMNS } = h.load('src/lib/db/sheetColumns.generated.ts');

const ID = 'fake-database';
const P = 'zz-mirror-reconcile-';
const fake = createFakeSheets(plan, { headers: { Miscellaneous: SHEET_COLUMNS.Miscellaneous.headers, MOA: SHEET_COLUMNS.MOA.headers, DeliveryReceiptItems: SHEET_COLUMNS.DeliveryReceiptItems.headers } });
const write = (sql, params) => db.inTransaction('test:mirror-reconcile', () => db.txQuery(sql, params));
const ZEROS = { missing: 0, extra: 0, changed: 0, moved: 0 };
const counts = (r) => ({ missing: r.missing, extra: r.extra, changed: r.changed, moved: r.moved });

async function fresh(tab) {
  await write('delete from aic.miscellaneous where code like $1', [`${P}%`]);
  for (const t of ['aic.mirror_rows', 'aic.mirror_dirty', 'aic.mirror_state']) await write(`delete from ${t} where tab = $1`, [tab]);
  const all = await renderAll(tab);
  fake.seed(ID, tab, [SHEET_COLUMNS[tab].headers, ...all.map((r) => r.values)]);
  await seedRowMap(tab, fake.io);
  fake.clearBatches();
  return all;
}

(async () => {
  await run('mirror-reconcile', [
    ['seeding matches every record of a clean tab', async () => {
      const all = await fresh('Miscellaneous');
      const rows = await db.dbQuery("select count(*) as n from aic.mirror_rows where tab = 'Miscellaneous'");
      assert.equal(Number(rows[0].n), all.length);
    }],
    ['a record missing from the Sheet is left unmapped by the seed', async () => {
      const all = await fresh('Miscellaneous');
      fake.seed(ID, 'Miscellaneous', [SHEET_COLUMNS.Miscellaneous.headers, ...all.slice(1).map((r) => r.values)]);
      assert.deepEqual(await seedRowMap('Miscellaneous', fake.io), { matched: all.length - 1, unmatched: 1 });
    }],
    ['a clean tab reports zero differences and writes nothing', async () => {
      const all = await fresh('Miscellaneous');
      const r = await reconcileTab('Miscellaneous', fake.io);
      assert.deepEqual([counts(r), r.compared, r.fixed], [ZEROS, all.length, true]);
      assert.equal(fake.batches.length, 0);
    }],
    ['a changed cell, a missing row, an extra row and two swapped rows are found and fixed, and a second pass is clean', async () => {
      await fresh('Miscellaneous');
      const grid = fake.rows(ID, 'Miscellaneous');
      assert.ok(grid.length > 10, 'the staging Miscellaneous tab should have more than 10 rows');
      grid[2][1] = 'EDITED BY HAND'; // changed
      const lost = grid[4][0];
      grid.splice(4, 1); // missing: a row deleted by hand (the rows below move up)
      [grid[6], grid[7]] = [grid[7], grid[6]]; // swapped
      grid.push(['zz-mirror-reconcile-extra', 'not in the database']); // extra
      fake.seed(ID, 'Miscellaneous', grid);
      const first = await reconcileTab('Miscellaneous', fake.io);
      assert.deepEqual([first.changed, first.missing, first.extra], [1, 1, 1]);
      assert.ok(first.moved >= 2);
      assert.equal(first.fixed, true);
      const after = fake.rows(ID, 'Miscellaneous').map((r) => r[0]);
      assert.ok(after.includes(lost) && !after.includes('zz-mirror-reconcile-extra'));
      assert.ok(!fake.rows(ID, 'Miscellaneous').some((r) => r[1] === 'EDITED BY HAND'));
      const second = await reconcileTab('Miscellaneous', fake.io);
      assert.deepEqual(counts(second), ZEROS);
      assert.equal(Number((await db.dbQuery("select count(*) as n from aic.mirror_rows where tab = 'Miscellaneous'"))[0].n), (await renderAll('Miscellaneous')).length);
    }],
    ['swapped rows are only renumbered: the Sheet is not rewritten', async () => {
      await fresh('Miscellaneous');
      const grid = fake.rows(ID, 'Miscellaneous');
      [grid[3], grid[4]] = [grid[4], grid[3]];
      fake.seed(ID, 'Miscellaneous', grid);
      const r = await reconcileTab('Miscellaneous', fake.io);
      assert.deepEqual([r.moved, r.changed, r.missing, r.extra], [2, 0, 0, 0]);
      assert.equal(fake.batches.length, 0);
    }],
    ['a value that looks like a formula, and a 2,000 character value, read back unchanged', async () => {
      await fresh('Miscellaneous');
      await write("insert into aic.miscellaneous (code, description) values ($1, '=1+1'), ($2, $3)", [`${P}f`, `${P}l`, 'x'.repeat(2000)]);
      const r = await reconcileTab('Miscellaneous', fake.io);
      assert.equal(r.missing, 2);
      const read = new Map(fake.rows(ID, 'Miscellaneous').map((row) => [row[0], row[1]]));
      assert.equal(read.get(`${P}f`), '=1+1');
      assert.equal(read.get(`${P}l`), 'x'.repeat(2000));
      assert.deepEqual(counts(await reconcileTab('Miscellaneous', fake.io)), ZEROS);
    }],
    ['formula columns of a tab are never changed', async () => {
      const all = await fresh('MOA');
      assert.ok(all.length > 2, 'the staging MOA tab should have rows');
      const grid = fake.rows(ID, 'MOA');
      grid.slice(1).forEach((row) => { row[4] = 'FORMULA'; }); // column E, the Status formula
      grid[2][7] = 'Notes edited by hand'; // an unprotected cell
      fake.seed(ID, 'MOA', grid);
      const r = await reconcileTab('MOA', fake.io);
      assert.deepEqual([r.changed, r.missing, r.extra], [1, 0, 0]);
      const out = fake.rows(ID, 'MOA');
      assert.ok(out.slice(1).every((row) => row[4] === 'FORMULA'));
      assert.notEqual(out[2][7], 'Notes edited by hand');
      assert.deepEqual(counts(await reconcileTab('MOA', fake.io)), ZEROS);
    }],
    // Final review I2: a check that writes nothing, and a stop on mass deletes.
    ['a dry run reports the differences and changes neither the Sheet nor the row map', async () => {
      await fresh('Miscellaneous');
      const grid = fake.rows(ID, 'Miscellaneous');
      grid[2][1] = 'EDITED BY HAND';
      grid.push(['zz-mirror-reconcile-extra', 'not in the database']);
      fake.seed(ID, 'Miscellaneous', grid);
      const mapBefore = JSON.stringify(await db.dbQuery("select key, row_number from aic.mirror_rows where tab = 'Miscellaneous' order by key"));
      const r = await reconcileTab('Miscellaneous', fake.io, { dryRun: true });
      assert.deepEqual([r.changed, r.extra, r.fixed, r.dryRun], [1, 1, false, true]);
      assert.equal(fake.batches.length, 0);
      assert.equal(JSON.stringify(fake.rows(ID, 'Miscellaneous')), JSON.stringify(grid));
      assert.equal(JSON.stringify(await db.dbQuery("select key, row_number from aic.mirror_rows where tab = 'Miscellaneous' order by key")), mapBefore);
    }],
    ['more than 50 extra rows are not deleted unless forced; the other repairs still happen', async () => {
      await fresh('Miscellaneous');
      const grid = fake.rows(ID, 'Miscellaneous');
      grid[2][1] = 'EDITED BY HAND';
      for (let i = 0; i < 60; i++) grid.push([`zz-mirror-reconcile-x${i}`, 'junk']);
      fake.seed(ID, 'Miscellaneous', grid);
      const r = await reconcileTab('Miscellaneous', fake.io);
      assert.match(r.error, /60 extra rows/);
      assert.equal(r.fixed, false);
      assert.equal(fake.rows(ID, 'Miscellaneous').length, grid.length); // nothing deleted
      assert.notEqual(fake.rows(ID, 'Miscellaneous')[2][1], 'EDITED BY HAND'); // the changed cell was repaired
      const forced = await reconcileTab('Miscellaneous', fake.io, { force: true });
      assert.equal(forced.fixed, true);
      assert.ok(!fake.rows(ID, 'Miscellaneous').some((row) => String(row[0]).startsWith('zz-mirror-reconcile-x')));
    }],
    ['a successful reconcile clears an earlier failure so the tab syncs again', async () => {
      await fresh('Miscellaneous');
      await write("insert into aic.mirror_state (tab, last_error, attempts, next_attempt_at) values ('Miscellaneous', 'interrupted', 3, now() + interval '30 minutes') on conflict (tab) do update set last_error = 'interrupted', attempts = 3, next_attempt_at = now() + interval '30 minutes'");
      await reconcileTab('Miscellaneous', fake.io);
      const [s] = await db.dbQuery("select last_error, attempts, next_attempt_at from aic.mirror_state where tab = 'Miscellaneous'");
      assert.deepEqual([s.last_error, s.attempts, s.next_attempt_at], [null, 0, null]);
    }],
    ['reconcile all stops starting tabs after its time budget', async () => {
      assert.deepEqual(await reconcileAll(fake.io, 0, { budgetMs: -1 }), {});
    }],
    ['a tab with no key column is matched by content, then by position', async () => {
      await fresh('MOA');
      const before = fake.rows(ID, 'MOA').length;
      const r = await reconcileTab('MOA', fake.io);
      assert.deepEqual(counts(r), ZEROS);
      assert.equal(fake.rows(ID, 'MOA').length, before);
    }],
    // Chris, 19 Dec 2026: item rows whose delivery receipt is gone stay on the Sheet; other extra rows are still removed.
    ['an item row whose delivery receipt does not exist is kept; an extra row of a real delivery receipt is removed', async () => {
      const all = await fresh('DeliveryReceiptItems');
      const width = SHEET_COLUMNS.DeliveryReceiptItems.headers.length;
      const real = all[0].values[0];
      const orphan = Array(width).fill(''); orphan[0] = 'zz-no-such-dr'; orphan[1] = '1'; orphan[3] = 'ORPHAN';
      const extra = Array(width).fill(''); extra[0] = real; extra[1] = '999'; extra[3] = 'EXTRA';
      const grid = fake.rows(ID, 'DeliveryReceiptItems'); grid.push(orphan, extra);
      fake.seed(ID, 'DeliveryReceiptItems', grid);
      const r = await reconcileTab('DeliveryReceiptItems', fake.io);
      assert.deepEqual([r.extra, r.fixed], [1, true]);
      const after = fake.rows(ID, 'DeliveryReceiptItems');
      assert.ok(after.some((x) => x[3] === 'ORPHAN') && !after.some((x) => x[3] === 'EXTRA'));
      assert.deepEqual(counts(await reconcileTab('DeliveryReceiptItems', fake.io)), ZEROS);
    }],
    // Rehearsal finding: Sheets shows a number to about 10 digits, the database keeps the whole value.
    ['a number the Sheet shows rounded is the same cell; a different number is not, and text is compared exactly', async () => {
      const iLat = SHEET_COLUMNS.Companies.headers.indexOf('Latitude');
      const a = Array(iLat + 1).fill(''), b = Array(iLat + 1).fill('');
      a[iLat] = '14.58339167'; b[iLat] = '14.583391670000001';
      assert.equal(sameRow('Companies', a, b), true);
      b[iLat] = '14.5834';
      assert.equal(sameRow('Companies', a, b), false);
      b[iLat] = ''; // empty against a number is a difference
      assert.equal(sameRow('Companies', a, b), false);
      a[0] = 'x'; b[0] = 'x '; b[iLat] = '14.58339167';
      assert.equal(sameRow('Companies', a, b), false); // text cells are exact
    }],
  ]).finally(async () => {
    await write('delete from aic.miscellaneous where code like $1', [`${P}%`]);
    for (const tab of ['Miscellaneous', 'MOA', 'DeliveryReceiptItems']) for (const t of ['aic.mirror_rows', 'aic.mirror_dirty', 'aic.mirror_state']) await write(`delete from ${t} where tab = $1`, [tab]);
    await closePool();
  });
})();
