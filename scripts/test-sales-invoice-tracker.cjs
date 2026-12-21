/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS harness loads server modules with isolated Sheets mocks. */
const assert = require('node:assert/strict');
const { load } = require('./test-service-invoice-tracker.cjs');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const item = (description, unitPrice, extra = {}) => ({ description, quantity: 1, unitPrice, ...extra });

// ---------- Task 1: Sales row rules ----------
const projection = () => load('src/lib/salesInvoiceTracker/projection.ts');
const base = { invoiceNo: '2313', status: 'created', date: '2026-12-21', companyName: 'X', items: [item('SEDIMENT FILTER', 1000)] };

test('isInSalesScope: 2313+ numeric non-drafts only', () => {
  const p = projection();
  assert.equal(p.SALES_TRACKER_FIRST_INVOICE, 2313);
  assert.equal(p.isInSalesScope('2313', 'created'), true);
  assert.equal(p.isInSalesScope('2312', 'created'), false);
  assert.equal(p.isInSalesScope('0802', 'created'), false);
  assert.equal(p.isInSalesScope('2313', 'draft'), false);
  assert.equal(p.isInSalesScope('DRAFT-1797235003413', 'draft'), false);
  assert.equal(p.isInSalesScope('2314', 'cancelled'), true);
  assert.equal(p.isInSalesScope('ABC', 'created'), false);
});

test('salesTrackerCategory follows Project > Treatment Package > Supplies/Consumables > Parts', () => {
  const { salesTrackerCategory: c } = projection();
  assert.equal(c(['Project', 'Parts']), 'Project');
  assert.equal(c(['Parts', 'Project']), 'Project');
  assert.equal(c(['Supplies', 'Treatment Package']), 'Treatment Package');
  assert.equal(c(['Parts', 'Supplies']), 'Supplies/ Consumables');
  assert.equal(c(['Consumables', 'Supplies']), 'Supplies/ Consumables');
  assert.equal(c(['Consumables']), 'Supplies/ Consumables');
  assert.equal(c(['Parts']), 'Parts');
  assert.equal(c(['Treatment Package']), 'Treatment Package');
  assert.equal(c([]), '');
  assert.equal(c(undefined), '');
  assert.equal(c(['Unknown']), '');
});

test('projectSalesTrackerRow: created invoice', () => {
  const r = projection().projectSalesTrackerRow({ ...base, poNo: 'SJEM-101526', manualCategories: ['Consumables', 'Supplies'] });
  assert.deepEqual(r, { a: 'Supplies/ Consumables', b: 'SJEM-101526', c: 46377, e: 'X', h: 'SEDIMENT FILTER', j: 1000 });
});

test('projectSalesTrackerRow: cancelled and void keep category, blank the rest', () => {
  const p = projection();
  for (const status of ['cancelled', 'void', 'deleted']) {
    assert.deepEqual(p.projectSalesTrackerRow({ ...base, status, manualCategories: ['Project'] }), { a: 'Project', b: 'CANCELLED', c: '', e: '', h: '', j: '' }, status);
  }
  assert.equal(p.projectSalesTrackerRow({ ...base, status: 'cancelled' }).a, '');
});

test('cancelledSalesRowFromLastWritten keeps only the category', () => {
  assert.deepEqual(projection().cancelledSalesRowFromLastWritten(['Parts', 'P', 46377, 'X', 'd', 5]), { a: 'Parts', b: 'CANCELLED', c: '', e: '', h: '', j: '' });
});

module.exports = { tests, test };
if (require.main === module) {
  (async () => {
    let failed = 0;
    for (const t of tests) {
      try { await t.fn(); console.log(`ok   ${t.name}`); }
      catch (error) { failed++; console.log(`FAIL ${t.name}\n     ${String(error && error.message || error).split('\n').join('\n     ')}`); }
    }
    console.log(`${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
  })();
}
