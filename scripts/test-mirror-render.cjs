/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database. */
// Mirror row rendering (plan 2026-12-18-sheets-mirror Task 3): every mirrored tab renders from the
// database exactly as the Sheets snapshot showed it. Needs tmp/migration/snapshot-20261218 and the staging import of it.
//   node --env-file=.env.local scripts/test-mirror-render.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

const SNAPSHOT = process.env.MIRROR_SNAPSHOT || 'tmp/migration/snapshot-20261218/database.json';
if (!usePostgresStaging()) { console.log('SKIP mirror-render: no STAGING_APP_DATABASE_URL'); process.exit(0); }
if (!fs.existsSync(SNAPSHOT)) { console.log(`SKIP mirror-render: no snapshot at ${SNAPSHOT}`); process.exit(0); }
const h = createHarness();
const db = h.load('src/lib/db/postgres.ts');
const { mirrorTabs } = h.load('src/lib/mirror/registry.ts');
const { renderRows, renderAll } = h.load('src/lib/mirror/render.ts');
const { SHEET_COLUMNS } = h.load('src/lib/db/sheetColumns.generated.ts');
const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));

// Documented exceptions: tab -> reason. A tab here is compared by row count only.
const EXCEPTIONS = {
  CompanyContacts: 'the live sheet has two rows with ContactId cont_25; the import re-keyed one, so the key lookup is ambiguous',
};
// Columns that changed in staging after the snapshot was captured (real logins), not format gaps.
const DRIFT = { Users: ['Last_Login'] };
// Rows the import leaves out on purpose: delivery-receipt items whose receipt no longer exists (106 negative-number leftovers).
const orphanFilter = {
  DeliveryReceiptItems: (row) => snapshot.tabs.DeliveryReceipts.formatted.slice(1).some((r) => String(r[0]) === String(row[0])),
};

// Equivalent renderings the mirror accepts, each documented:
//  - the same instant written as ISO with or without .000 milliseconds, or as "yyyy-mm-dd hh:mm:ss" (the sheet holds all forms);
//  - JSON text compared as JSON (jsonb reorders keys and adds spaces after : and ,);
//  - coordinates: the sheet showed 8 decimals, the database keeps the full number (a more exact value, not a format gap);
//  - the legacy literal text NULL in a numeric cell, which the import stored as an empty value.
function instant(v) {
  const m = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?Z?$/.exec(v);
  return m ? `${m[1]} ${m[2]}` : null;
}
function same(header, a, b) {
  if (a === b) return true;
  if (instant(a) && instant(a) === instant(b)) return true;
  if (/^[\[{]/.test(a) && /^[\[{]/.test(b)) {
    try { return JSON.stringify(sortKeys(JSON.parse(a))) === JSON.stringify(sortKeys(JSON.parse(b))); } catch { return false; }
  }
  if (/^(Latitude|Longitude)$/i.test(header) && Math.abs(Number(a) - Number(b)) < 1e-7) return true;
  if ((a === 'NULL' && b === '') || (a === '' && b === 'NULL')) return true;
  return false;
}
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

const trim = (cells) => { const c = cells.map((v) => String(v ?? '')); while (c.length && c[c.length - 1] === '') c.pop(); return c; };

run('mirror-render', [
  ...mirrorTabs().map(({ tab, keyColumn }) => [`${tab} renders as the snapshot showed it`, async () => {
    const snap = snapshot.tabs[tab];
    if (!snap) return; // tab absent from the snapshot
    const def = SHEET_COLUMNS[tab];
    const expected = snap.formatted.slice(1).filter((r) => r.some((c) => String(c).trim() !== '')).filter(orphanFilter[tab] || (() => true)).map((r) => trim(r.slice(0, def.headers.length))); // cells beyond the headers (QuotationDetails column M) are not mirrored
    const rendered = (await renderAll(tab)).map((r) => ({ key: r.key, values: trim(r.values) }));
    if (EXCEPTIONS[tab]) { assert.equal(rendered.length, expected.length); return; }
    const keyIndex = def.pk ? def.headers.findIndex((h) => def.targets[h]?.column === keyColumn) : -1;
    const problems = [];
    if (keyIndex >= 0) {
      const byKey = new Map(rendered.map((r) => [r.values[keyIndex] ?? '', r.values]));
      for (const row of expected) {
        const got = byKey.get(row[keyIndex] ?? '');
        if (!got) { problems.push(`missing key ${row[keyIndex]}`); continue; }
        def.headers.forEach((header, i) => { if (!(DRIFT[tab] || []).includes(header) && !same(header, got[i] ?? '', row[i] ?? '')) problems.push(`${header} (key ${row[keyIndex]}): sheet ${JSON.stringify(row[i] ?? '').slice(0, 60)} vs db ${JSON.stringify(got[i] ?? '').slice(0, 60)}`); });
      }
      if (rendered.length !== expected.length) problems.push(`row count: sheet ${expected.length} vs db ${rendered.length}`);
    } else {
      const a = rendered.map((r) => JSON.stringify(r.values)).sort();
      const b = expected.map((r) => JSON.stringify(r)).sort();
      if (a.length !== b.length) problems.push(`row count: sheet ${b.length} vs db ${a.length}`);
      for (let i = 0, j = 0; i < a.length && j < b.length;) {
        if (a[i] === b[j]) { i++; j++; } else if (a[i] < b[j]) { problems.push(`db only: ${a[i].slice(0, 80)}`); i++; } else { problems.push(`sheet only: ${b[j].slice(0, 80)}`); j++; }
      }
    }
    assert.equal(problems.length, 0, `${tab}: ${problems.length} differences, first: ${problems.slice(0, 5).join(' | ')}`);
  }]),
  ['renderRows returns only keys that exist', async () => {
    const all = await renderAll('Departments');
    const first = all[0];
    const got = await renderRows('Departments', [first.key, 'no-such-key-zz']);
    assert.deepEqual([...got.keys()], [first.key]);
    assert.deepEqual(got.get(first.key), first.values);
  }],
  // Final review I4: a Sheets cell holds at most 50,000 characters; longer text must not block the tab's whole batch.
  ['a cell longer than a Sheets cell is cut so one record cannot block its tab', async () => {
    const code = 'zz-mirror-render-long';
    const scratch = new Error('rollback');
    await assert.rejects(db.inTransaction('test:mirror-render', async () => {
      await db.txQuery('insert into aic.miscellaneous (code, description) values ($1, $2)', [code, 'y'.repeat(60000)]);
      const cell = (await renderRows('Miscellaneous', [code])).get(code)[1];
      assert.equal(cell.length, 49000);
      throw scratch;
    }), (e) => e === scratch);
  }],
  ['a cell starting with = and a 2,000 character cell render unchanged', async () => {
    const code = 'zz-mirror-render-test';
    const long = 'x'.repeat(2000);
    const scratch = new Error('rollback');
    await assert.rejects(db.inTransaction('test:mirror-render', async () => {
      await db.txQuery('insert into aic.miscellaneous (code, description) values ($1, $2)', [code, '=1+1']);
      assert.deepEqual((await renderRows('Miscellaneous', [code])).get(code), [code, '=1+1']);
      await db.txQuery('update aic.miscellaneous set description = $2 where code = $1', [code, long]);
      assert.deepEqual((await renderRows('Miscellaneous', [code])).get(code), [code, long]);
      throw scratch;
    }), (e) => e === scratch);
  }],
]).finally(closePool);
