/* eslint-disable @typescript-eslint/no-require-imports -- Isolated server test harness. */
const assert = require('node:assert/strict');
const { load, fakeSheets, loadLiquidationSheets } = require('./liquidation-test-harness.cjs');
const validation = load('src/lib/liquidation-validation.ts');
const PRESET = 'Supplier is not VAT-registered';
const MISSING = /Receipt item 1: Choose why this receipt is Non-VAT\./;

const input = { date: '2026-11-11', description: 'FUEL', category: 'MISC-FUEL', amount: 100, grossAmount: 100, supplierName: 'PETRON', address: 'ADDRESS', noReceiptNumber: true, nonVatReason: PRESET };
const vatInput = { ...input, noReceiptNumber: undefined, vat: 10.71, tin: '000', siNumber: '1' };
const liq = (status = 'SAVED', approver = '') => ['liq', 'CTRL-1', 'owner', '100', status, approver];
/** Stored row built by the real mapper, with text apostrophes removed as Sheets would. */
const stored = (item, id = 'a') => {
  const { mapReceiptItemToRow } = loadLiquidationSheets(fakeSheets(), '\nexport { mapReceiptItemToRow };');
  return mapReceiptItemToRow({ ...item, receiptItemId: id, liquidationId: 'liq', receiptImageUrl: '' }, 'owner', 'then')
    .map((cell) => cell.replace(/^'/, ''));
};
const confirmed = { ...input, nonVatConfirmedBy: 'boss', nonVatConfirmedAt: '2026-11-12T00:00:00Z' };
const sheetsWith = (receipts, status, approver) => fakeSheets({ liquidations: [liq(status, approver)], receipts });

async function task1() {
  assert.deepEqual([...validation.NON_VAT_REASONS], [PRESET, 'No official receipt (fare, tip and similar)']);
  const save = async (item, existing = []) => {
    const fake = sheetsWith(existing);
    await loadLiquidationSheets(fake).replaceReceiptItems('liq', Array.isArray(item) ? item : [item], 'owner');
    return fake.calls.append[0].requestBody.values;
  };
  for (const nonVatReason of [undefined, '', 'Other:', 'Other:   ', 'because']) {
    await assert.rejects(save({ ...input, nonVatReason }), MISSING, String(nonVatReason));
  }
  for (const nonVatReason of [PRESET, 'Other: roadside vendor']) {
    const [row] = await save({ ...input, nonVatReason });
    assert.equal(row.length, 37);
    assert.equal(row[34], nonVatReason);
  }
  assert.equal((await save(vatInput))[0][34], '');

  const forged = { ...input, nonVatConfirmedBy: 'owner', nonVatConfirmedAt: 'now' };
  assert.deepEqual((await save(forged))[0].slice(35), ['', '']);
  const added = sheetsWith([]);
  await loadLiquidationSheets(added).addReceiptItems('liq', [forged], 'owner');
  assert.equal(added.calls.append[0].range, 'ReceiptItems!A:AK');
  assert.deepEqual(added.calls.append[0].requestBody.values[0].slice(35), ['', '']);

  const existing = [stored(confirmed)];
  assert.deepEqual((await save({ ...input }, existing))[0].slice(35), ['boss', '2026-11-12T00:00:00Z']);
  for (const change of [{ amount: 90 }, { nonVatReason: 'Other: x' }, { siNumber: '9', noReceiptNumber: undefined }]) {
    assert.deepEqual((await save({ ...confirmed, ...change }, existing))[0].slice(35), ['', ''], JSON.stringify(change));
  }
  const twice = await save([{ ...input }, { ...input }], existing);
  assert.deepEqual(twice.map((row) => row[35]), ['boss', '']);
  console.log('Non-VAT reason and carried confirmation checks passed.');
}

(async () => { await task1(); })().catch((error) => { console.error(error); process.exit(1); });
