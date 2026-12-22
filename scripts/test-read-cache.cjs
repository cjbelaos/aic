/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against a PostgreSQL database with the migrations applied. */
// Read cache (src/lib/db/readCache.ts, migration 20261222100000_table_versions.sql): an unchanged table is served
// from memory, and any committed change is seen on the next read. Uses the Miscellaneous table with rows keyed
// "zz-read-cache-*"; every row it makes is removed in finally.
//   node --env-file=.env.local scripts/test-read-cache.cjs
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) { console.log('SKIP read-cache: no STAGING_APP_DATABASE_URL'); process.exit(0); }
const h = createHarness();
const db = h.load('src/lib/db/postgres.ts');
const cache = h.load('src/lib/db/readCache.ts');
const { sheetRowsByHeaders } = h.load('src/lib/db/sheetRows.ts');

const TAB = 'Miscellaneous';
const HEADERS = ['Code', 'Description'];
const P = 'zz-read-cache-';
const ACTOR = 'test:read-cache';
const write = (sql, params) => db.inTransaction(ACTOR, () => db.txQuery(sql, params));
const read = () => sheetRowsByHeaders(TAB, HEADERS);
const ours = (rows) => rows.filter((r) => r[0].startsWith(P)).map((r) => r.join('|')).sort();
const version = async (table = 'miscellaneous') => (await db.dbQuery('select version::text as v from aic.table_versions where table_name = $1', [table]))[0]?.v;
const stats = () => cache.readCacheStats();

async function cleanup() { await write('delete from aic.miscellaneous where code like $1', [`${P}%`]); }

(async () => {
  try {
    await cleanup();
    await run('read-cache', [
      ['a second read of an unchanged table is served from memory', async () => {
        cache.clearReadCache();
        const first = await read();
        const second = await read();
        assert.deepEqual(second, first);
        assert.deepEqual(stats(), { hits: 1, misses: 1, direct: 0 });
      }],
      ['a committed insert, update and delete are each seen on the next read', async () => {
        cache.clearReadCache();
        await read();
        await write('insert into aic.miscellaneous (code, description) values ($1, $2)', [`${P}a`, 'first']);
        assert.deepEqual(ours(await read()), [`${P}a|first`]);
        await write('update aic.miscellaneous set description = $2 where code = $1', [`${P}a`, 'changed']);
        assert.deepEqual(ours(await read()), [`${P}a|changed`]);
        await write('delete from aic.miscellaneous where code = $1', [`${P}a`]);
        assert.deepEqual(ours(await read()), []);
        assert.equal(stats().hits, 0, 'every read after a change goes to the database');
      }],
      ['a rolled-back save leaves the version and the cached read as they were', async () => {
        cache.clearReadCache();
        await read();
        const before = await version();
        await assert.rejects(db.inTransaction(ACTOR, async () => {
          await db.txQuery('insert into aic.miscellaneous (code, description) values ($1, $2)', [`${P}rolled`, 'x']);
          throw new Error('stop');
        }));
        assert.equal(await version(), before);
        assert.deepEqual(ours(await read()), []);
        assert.equal(stats().hits, 1);
      }],
      ['a save that writes many rows gives the table one new version', async () => {
        const before = BigInt(await version());
        await write('insert into aic.miscellaneous (code, description) select $1 || g, $2 from generate_series(1, 25) g', [`${P}bulk-`, 'bulk']);
        const after = BigInt(await version());
        assert.equal(after - before, 1n, 'one bump per table per save, not per row (nothing else writes this table during the test)');
        assert.equal(ours(await read()).length, 25);
        await cleanup();
      }],
      ['reads inside a save see its own writes and do not use or fill the cache', async () => {
        cache.clearReadCache();
        await read();
        await db.inTransaction(ACTOR, async () => {
          await db.txQuery('insert into aic.miscellaneous (code, description) values ($1, $2)', [`${P}in-save`, 'mine']);
          assert.deepEqual(ours(await read()), [`${P}in-save|mine`]);
        });
        assert.equal(stats().direct, 1);
        assert.deepEqual(ours(await read()), [`${P}in-save|mine`]);
        await cleanup();
      }],
      ['changing a returned row does not change what the cache gives next', async () => {
        cache.clearReadCache();
        await write('insert into aic.miscellaneous (code, description) values ($1, $2)', [`${P}copy`, 'original']);
        const rows = await read();
        rows.find((r) => r[0] === `${P}copy`)[1] = 'tampered';
        assert.deepEqual(ours(await read()), [`${P}copy|original`]);
        assert.equal(stats().hits, 1);
        await cleanup();
      }],
      ['a change made in another session is seen (the version lives in the database, not in this server)', async () => {
        cache.clearReadCache();
        await read();
        const { Client } = require('pg');
        const other = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
        await other.connect();
        try {
          await other.query('begin');
          await other.query("select set_config('aic.actor', $1, true)", [ACTOR]);
          await other.query('insert into aic.miscellaneous (code, description) values ($1, $2)', [`${P}other`, 'elsewhere']);
          assert.deepEqual(ours(await read()), [], 'not visible before it commits');
          await other.query('commit');
        } finally { await other.end(); }
        assert.deepEqual(ours(await read()), [`${P}other|elsewhere`]);
        await cleanup();
      }],
      ['parallel identical reads share one trip to the database', async () => {
        cache.clearReadCache();
        const slow = () => cache.cachedRead('aic.miscellaneous', 'select clock_timestamp()::text as t, pg_sleep(0.3)::text as s');
        const results = await Promise.all([slow(), slow(), slow()]);
        assert.equal(new Set(results.map((r) => r[0].t)).size, 1, 'one query ran for all three');
        assert.equal(stats().misses, 3);
        assert.equal((await slow())[0].t, results[0][0].t);
        assert.equal(stats().hits, 1);
      }],
      ['a table without a version row is always read directly', async () => {
        cache.clearReadCache();
        const saved = await version();
        const admin = process.env.TEST_ADMIN_DATABASE_URL;
        if (!admin) { console.log('    (skipped: TEST_ADMIN_DATABASE_URL not set)'); return; }
        const { Client } = require('pg');
        const owner = new Client({ connectionString: admin });
        await owner.connect();
        try {
          await owner.query("delete from aic.table_versions where table_name = 'miscellaneous'");
          await read(); await read();
          assert.deepEqual(stats(), { hits: 0, misses: 0, direct: 2 });
        } finally {
          await owner.query("insert into aic.table_versions (table_name, version) values ('miscellaneous', $1) on conflict do nothing", [saved]);
          await owner.end();
        }
      }],
      ['AIC_READ_CACHE=off reads directly', async () => {
        cache.clearReadCache();
        process.env.AIC_READ_CACHE = 'off';
        try { await read(); await read(); } finally { delete process.env.AIC_READ_CACHE; }
        assert.deepEqual(stats(), { hits: 0, misses: 0, direct: 2 });
      }],
    ]);
  } finally {
    await cleanup().catch(() => {});
    await closePool();
  }
})();
