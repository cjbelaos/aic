/* eslint-disable @typescript-eslint/no-require-imports -- Isolated server test harness. */
const assert = require('node:assert/strict');
const { load, fakeSheets, loadLiquidationSheets } = require('./liquidation-test-harness.cjs');

const rules = load('src/lib/liquidation-reference-edit.ts', {
  '@/lib/liquidation-validation': load('src/lib/liquidation-validation.ts'),
});
const { applyReferenceEdit, parseReferenceEdits, canEditReferences } = rules;
const item = { receiptItemId: 'a', liquidationId: 'liq', date: '2026-11-11', description: 'FUEL', category: 'MISC-FUEL', amount: 1120, grossAmount: 1120, receiptImageUrl: '', noReceiptNumber: true };
const edit = { receiptItemId: 'a', date: '2026-11-11', siNumber: '', bsNumber: '', orNumber: '', drNumber: '', crNumber: '', refNo: '', checkNo: '', cvNo: '', tin: '', supplierName: 'petron', address: 'address', vatApplied: false };
const vatEdit = { ...edit, vatApplied: true, tin: '000-111', siNumber: '000123' };

// dates follow the corrected receipt date
const dated = applyReferenceEdit(item, { ...edit, date: '2026-11-12', siNumber: ' si-1 ', bsNumber: 'bi-1' });
assert.equal(dated.date, '2026-11-12');
assert.equal(dated.siNumber, 'SI-1');
assert.equal(dated.siDate, '2026-11-12');
assert.equal(dated.bsDate, '2026-11-12');
assert.equal(dated.supplierName, 'PETRON');
assert.ok(!dated.noReceiptNumber, 'a number clears the tick');
assert.equal(applyReferenceEdit(dated, edit).siDate, edit.date, 'no number left: SI date stays the receipt date');
assert.equal(applyReferenceEdit(dated, edit).bsDate, undefined);
for (const field of ['refNo', 'checkNo', 'cvNo']) {
  assert.equal(applyReferenceEdit(item, { ...edit, [field]: 'x' }).othersDate, item.date);
}
assert.equal(applyReferenceEdit(item, edit).noReceiptNumber, true);

// VAT
const on = applyReferenceEdit(item, vatEdit);
assert.deepEqual([on.vat, on.amount, on.grossAmount], [120, 1000, 1120]);
const off = applyReferenceEdit(on, { ...vatEdit, vatApplied: false });
assert.deepEqual([off.vat, off.amount, off.grossAmount], [undefined, 1120, 1120]);
const kept = applyReferenceEdit({ ...item, vat: 99, amount: 1000 }, vatEdit);
assert.deepEqual([kept.vat, kept.amount], [99, 1000], 'an untouched toggle changes no money');
const legacy = { ...item, amount: 112, grossAmount: undefined };
const legacyOn = applyReferenceEdit(legacy, vatEdit);
assert.deepEqual([legacyOn.grossAmount, legacyOn.vat, legacyOn.amount], [112, 12, 100]);
assert.equal(applyReferenceEdit(legacy, edit).grossAmount, undefined);
assert.deepEqual(applyReferenceEdit({ ...item, ewt: 20, amount: 1100 }, vatEdit).amount, 980);
assert.throws(() => applyReferenceEdit(item, { ...vatEdit, tin: ' ' }), /TIN/);
assert.throws(() => applyReferenceEdit(item, { ...vatEdit, siNumber: '' }), /reference number/);

// input
assert.deepEqual(parseReferenceEdits([edit]), [edit]);
for (const key of ['grossAmount', 'ewt', 'description', 'category']) {
  assert.throws(() => parseReferenceEdits([{ ...edit, [key]: 1 }]), new RegExp(key));
}
for (const bad of [[], undefined, [edit, edit], [{ ...edit, date: '11/11/2026' }], [{ ...edit, date: '2026-02-30' }], [{ ...edit, vatApplied: 'yes' }], [{ ...edit, siNumber: undefined }], [{ ...edit, receiptItemId: '' }]]) {
  assert.throws(() => parseReferenceEdits(bad));
}

// access
const approved = { userId: 'owner', approvedByUserId: 'boss', status: 'APPROVED' };
assert.equal(canEditReferences(approved, { isAdmin: true, isCfo: false }), true);
assert.equal(canEditReferences(approved, { isAdmin: false, isCfo: true }), true);
assert.equal(canEditReferences(approved, { isAdmin: false, isCfo: false, userId: 'owner' }), false);
assert.equal(canEditReferences(approved, { isAdmin: false, isCfo: false, userId: 'boss' }), false);
assert.equal(canEditReferences({ ...approved, status: 'SUBMITTED' }, { isAdmin: true, isCfo: true }), false);

// writer
const row = (id, liquidationId) => {
  const cells = Array(34).fill('');
  Object.assign(cells, { 0: id, 1: liquidationId, 2: '2026-11-11', 3: 'FUEL', 4: 'MISC-FUEL', 5: '1120', 25: '1120', 28: 'maker', 29: '2026-11-11T00:00:00Z' });
  return cells;
};
const setup = (extra = {}, status = 'APPROVED') => fakeSheets({
  liquidations: [['liq', 'CTRL-1', 'owner', '1120', status], ['else', '', 'owner', '0', 'APPROVED']],
  receipts: [row('z', 'else'), Array(34).fill(''), row('a', 'liq')], ...extra,
});

(async () => {
  const fake = setup();
  const saved = await loadLiquidationSheets(fake).updateReceiptReferences('liq', [vatEdit], 'cfo');
  assert.equal(saved[0].vat, 120);
  assert.equal(fake.calls.batchUpdate.length, 1);
  assert.equal(fake.calls.update.length + fake.calls.append.length + fake.calls.structural.length, 0);
  const { valueInputOption, data } = fake.calls.batchUpdate[0].requestBody;
  assert.equal(valueInputOption, 'USER_ENTERED');
  assert.deepEqual(data.map(d => d.range), ['C4', 'F4', 'H4:X4', 'AA4', 'AE4:AF4', 'AH4', 'AI4:AK4'].map(c => `ReceiptItems!${c}`));
  assert.equal(data[1].values[0][0], '1000');
  assert.equal(data[2].values[0][0], "'000123");
  assert.equal(data[2].values[0][1], '2026-11-11');
  assert.equal(data[2].values[0][12], "'000-111");
  assert.equal(data[4].values[0][0], 'cfo');
  assert.deepEqual(data[6].values, [['', '', '']], 'switching VAT on clears the Non-VAT record');

  const switchedOff = setup({ receipts: [Object.assign(row('a', 'liq'), { 5: '1000', 21: '000-111', 26: '120', 7: 'SI-1' })] });
  const [off1] = await loadLiquidationSheets(switchedOff).updateReceiptReferences('liq', [{ ...edit, siNumber: 'SI-1' }], 'cfo');
  const cleared = switchedOff.calls.batchUpdate[0].requestBody.data.find(d => d.range === 'ReceiptItems!AI2:AK2').values[0];
  assert.deepEqual(cleared.slice(0, 2), ['Corrected by Admin/CFO', 'cfo']);
  assert.ok(!Number.isNaN(Date.parse(cleared[2])));
  assert.equal(off1.nonVatConfirmedBy, 'cfo');

  const untouched = setup();
  await loadLiquidationSheets(untouched).updateReceiptReferences('liq', [{ ...edit, siNumber: 'SI-1' }], 'cfo');
  assert.deepEqual(untouched.calls.batchUpdate[0].requestBody.data.map(d => d.range),
    ['C4', 'H4:X4', 'AE4:AF4', 'AH4'].map(c => `ReceiptItems!${c}`), 'no money cell is rewritten while VAT is unchanged');

  const blankGross = setup({ receipts: [Object.assign(row('a', 'liq'), { 5: '112', 25: '' })] });
  await loadLiquidationSheets(blankGross).updateReceiptReferences('liq', [vatEdit], 'cfo');
  assert.deepEqual(blankGross.calls.batchUpdate[0].requestBody.data.find(d => d.range === 'ReceiptItems!Z2').values, [['112']]);

  for (const [fixture, edits, error] of [
    [setup(), [vatEdit, { ...edit, receiptItemId: 'z' }], /not found/],
    [setup({}, 'SUBMITTED'), [edit], /approved/i],
    [setup({ onGet: (range, receipts) => { if (range === 'ReceiptItems!A2:A') receipts.shift(); } }), [edit], /changed/],
  ]) {
    await assert.rejects(loadLiquidationSheets(fixture).updateReceiptReferences('liq', edits, 'cfo'), error);
    assert.equal(fixture.calls.batchUpdate.length, 0);
  }
  console.log('Liquidation reference edit checks passed.');
})().catch((error) => { console.error(error); process.exit(1); });
