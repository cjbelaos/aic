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

async function task2() {
  const legacy = { ...input, noReceiptNumber: undefined, nonVatReason: undefined };
  const people = (requiresApproval, approver) => ({
    '@/lib/userSheets': { getUsers: async () => [{ userId: 'owner', fullName: 'Owner', departmentId: 1, requiresApproval }] },
    '@/lib/userApproverSheets': { getApproverForRequester: async () => approver ? { approverUserId: approver } : null },
  });
  const submit = (fake, mocks = people(true, 'boss')) => loadLiquidationSheets(fake, '', mocks).updateLiquidationStatus('liq', 'SUBMITTED', 'owner');
  const written = (fake, column) => fake.calls.update.find((call) => call.range === `Liquidations!${column}2`)?.requestBody.values[0][0];

  const incomplete = [
    [legacy, /reference number|Receipt has no number/],
    [{ ...legacy, noReceiptNumber: true }, MISSING],
    [{ ...input, supplierName: '' }, /Supplier Name/],
    [{ ...vatInput, tin: '' }, /TIN/],
    [{ ...vatInput, siNumber: undefined, noReceiptNumber: true }, /document reference/],
  ];
  for (const [item, message] of incomplete) {
    assert.match(validation.getIncompleteReceiptError([item]), message);
    const fake = sheetsWith([stored(item)]);
    await assert.rejects(submit(fake), message);
    assert.equal(fake.calls.update.length, 0);
  }

  const waiting = sheetsWith([stored(input)]);
  await submit(waiting);
  assert.equal(written(waiting, 'E'), 'SUBMITTED');

  const exempt = sheetsWith([stored(input)]);
  await submit(exempt, people(false, 'boss'));
  assert.deepEqual([written(exempt, 'E'), written(exempt, 'F')], ['SUBMITTED', 'boss']);
  await assert.rejects(submit(sheetsWith([stored(input)]), people(false, null)), /No approver is configured/);
  for (const item of [vatInput, confirmed]) {
    const auto = sheetsWith([stored(item)]);
    await submit(auto, people(false, null));
    assert.equal(written(auto, 'E'), 'APPROVED');
  }

  const decide = (fake, action) => loadLiquidationSheets(fake).updateLiquidationApproval('liq', action, 'boss', 'Boss', '', 'note');
  const blocked = [
    [input, /Receipt item 1: Non-VAT has not been confirmed by a manager\./],
    [{ ...input, nonVatConfirmedBy: 'boss' }, /not been confirmed/],
    [{ ...input, nonVatConfirmedAt: 'now' }, /not been confirmed/],
    [{ ...confirmed, nonVatReason: undefined }, MISSING],
    [{ ...vatInput, address: '' }, /Supplier Address/],
  ];
  for (const [item, message] of blocked) {
    const fake = sheetsWith([stored(item)], 'SUBMITTED', 'boss');
    await assert.rejects(decide(fake, 'approve'), message);
    assert.equal(fake.calls.update.length, 0);
    for (const action of ['request_change', 'reject']) await decide(sheetsWith([stored(item)], 'SUBMITTED', 'boss'), action);
  }
  const ready = sheetsWith([stored(vatInput, 'v'), stored(confirmed, 'n'), Array(37).fill('')], 'SUBMITTED', 'boss');
  await decide(ready, 'approve');
  assert.equal(written(ready, 'E'), 'APPROVED');
  console.log('Non-VAT submit and approval gate checks passed.');
}

(async () => { await task1(); await task2(); })().catch((error) => { console.error(error); process.exit(1); });
