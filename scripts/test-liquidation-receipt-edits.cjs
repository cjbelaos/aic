/* eslint-disable @typescript-eslint/no-require-imports -- Isolated server validation harness. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

function load(file, mocks = {}, extra = '') {
  const fixtureModule = { exports: {} };
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8') + extra, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  new Function('require', 'module', 'exports', compiled)(
    (id) => id in mocks ? mocks[id] : require(id), fixtureModule, fixtureModule.exports,
  );
  return fixtureModule.exports;
}

const validation = load('src/lib/liquidation-validation.ts');
const { validateItems } = load('src/lib/liquidationSheets.ts', {
  '@/lib/liquidation-validation': validation,
  '@/lib/googleSheets': {},
  '@/lib/liquidation-reference-edit': load('src/lib/liquidation-reference-edit.ts', { '@/lib/liquidation-validation': validation }),
}, '\nexport { validateItems };');
const legacy = { date: '2026-10-07', description: 'OLD RECEIPT', category: 'Other', amount: 100, vat: 0 };
const valid = { ...legacy, description: 'NEW RECEIPT', supplierName: 'SUPPLIER', address: 'ADDRESS', noReceiptNumber: true, nonVatReason: 'Supplier is not VAT-registered' };
const stored = Array.from({ length: 8 }, (_, i) => ({ ...legacy, description: `RECEIPT ${i + 1}` }));
const updated = stored.map((item, i) => i === 7 ? valid : item);
assert.equal(validateItems(updated, stored).length, 8, 'receipt 8 saves despite incomplete receipt 1');
assert.match(validation.getVatVendorError(updated), /Receipt item 1:/, 'submission still rejects legacy gaps');
assert.equal(validateItems(stored.slice(1), stored).length, 7, 'deletion preserves unchanged legacy receipts');
assert.throws(() => validateItems([...stored, legacy], stored), /Receipt item 9:/, 'new incomplete receipt is blocked');
assert.throws(() => validateItems([...stored, stored[0]], stored), /Receipt item 9:/, 'duplicate cannot reuse legacy exemption');
assert.throws(() => validateItems(stored.map((item, i) => i === 7 ? { ...item, amount: 200 } : item), stored), /Receipt item 8:/);
for (const field of ['supplierName', 'address']) {
  assert.throws(() => validateItems([{ ...valid, [field]: ' ' }]), /Enter/);
}
assert.throws(() => validateItems([{ ...valid, vat: 12 }]), /TIN/);
assert.throws(() => validateItems([{ ...valid, vat: 12, tin: '123' }]), /document reference/);
assert.equal(validateItems([{ ...valid, vat: 12, tin: '123', siNumber: 'SI-1' }]).length, 1);
assert.equal(validateItems([valid]).length, 1, 'non-VAT receipt needs no TIN or reference');
console.log('Liquidation receipt edit/add regression checks passed.');

const pairs = [['siNumber','siDate'], ['drNumber','drDate'], ['crNumber','crDate'], ['bsNumber','bsDate'], ['orNumber','orDate'], ['refNo','othersDate'], ['checkNo','othersDate'], ['cvNo','othersDate']];
for (const [reference, dateField] of pairs) {
  const saved = validateItems([{ ...valid, [reference]: 'DOC-1', [dateField]: '2000-01-01' }])[0];
  assert.equal(saved[dateField], valid.date);
  const cleared = validateItems([{ ...saved, [reference]: ' ', noReceiptNumber: true }])[0];
  // With no number left, the SI date falls back to the receipt date.
  assert.equal(cleared[dateField], dateField === 'siDate' ? valid.date : undefined);
  assert.equal(cleared.date, valid.date);
}
assert.equal(validateItems([{ ...valid, refNo: '', checkNo: 'CHECK' }])[0].othersDate, valid.date);
console.log('Receipt reference date synchronization checks passed.');

const unticked = { ...valid, noReceiptNumber: undefined };
assert.throws(() => validateItems([unticked]), /Receipt item 1: Enter a reference number .*Receipt has no number/);
assert.equal(validateItems([valid])[0].noReceiptNumber, true);
assert.throws(() => validateItems([{ ...valid, vat: 12, tin: '123' }]), /document reference|reference number/);
assert.match(validation.getReferenceRequiredError([{ ...valid, vat: 12 }]), /Receipt item 1: A VAT receipt needs a reference number\./);
assert.ok(!validateItems([{ ...valid, siNumber: 'SI-9' }])[0].noReceiptNumber, 'a number clears the tick');
assert.equal(validateItems(stored, stored).length, 8, 'legacy receipts without numbers stay saveable');
assert.throws(() => validateItems([{ ...unticked }], [valid]), /reference number/, 'removing the tick is a change');
const linked = { ...legacy, ftiControlNo: 'CTRL-1' };
for (const ftiControlNo of ['CTRL-2', undefined]) {
  assert.equal(validateItems([{ ...linked, ftiControlNo }], [linked]).length, 1, 'relinking is not a receipt change');
}
console.log('Receipt reference requirement checks passed.');
