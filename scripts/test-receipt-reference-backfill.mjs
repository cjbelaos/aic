import assert from 'node:assert/strict';
process.argv.push('--self-test');
const { planBackfill, unverifiedChanges } = await import('./backfill-receipt-reference-dates.mjs');
const headers = ['ReceiptItemId','Date','SINumber','SIDate','DRNumber','DRDate','CRNumber','CRDate','BSNumber','BSDate','ORNumber','ORDate','RefNo','CheckNo','CVNo','OthersDate'];
const rows = [headers,
 ['one', 46000, 'SI', '', 'DR', 'existing', 'CR', '', 'BS', '', 'OR', '', '', 'CHECK', '', ''],
 ['two', '', 'SI'],
 ['three', 46001, '', 'keep'],
 ['four', 46002],
 ['five', 46003, '', '', '', '', '', '', '', '', 'OR', 46003],
];
const plan = planBackfill(rows);
assert.deepEqual(plan.changes.filter(c => c.receiptItemId === 'four'),
  [{ range: 'ReceiptItems!D5', receiptItemId: 'four', field: 'SIDate', value: 46002 }], 'no number at all gets SIDate');
assert.ok(!plan.changes.some(c => ['three', 'five'].includes(c.receiptItemId)), 'filled SIDate and other references are left alone');
assert.equal(plan.changes.length, 6);
assert.equal(plan.skippedBlankDate, 1);
assert.equal(plan.changedRows, 2);
assert.ok(plan.changes.filter(c => c.receiptItemId === 'one').every(c => c.value === 46000));
assert.ok(!plan.changes.some(c => c.field === 'DRDate'));
assert.throws(() => planBackfill([['Date']]), /Missing or duplicate/);
for (const change of plan.changes) {
 const col = change.range.split('!')[1].match(/[A-Z]+/)[0];
 let index = 0;
 for (const char of col) index = index * 26 + char.charCodeAt(0) - 64;
 rows[Number(change.range.match(/\d+$/)[0]) - 1][index - 1] = change.value;
}
assert.equal(planBackfill(rows).changes.length, 0);
const written = [{ range: 'ReceiptItems!P2', value: 1 }, { range: 'ReceiptItems!D3', value: 2 }];
const sheet = [[], Object.assign([], { 15: 1 }), Object.assign([], { 3: 9 })];
assert.deepEqual(unverifiedChanges(sheet, written), [written[1]]);
console.log('Backfill blank-only, reference mapping, missing-date, and idempotency checks passed.');
