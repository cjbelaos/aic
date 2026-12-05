/* eslint-disable @typescript-eslint/no-require-imports -- Isolated server test harness. */
const assert = require('node:assert/strict');
const { fakeSheets, loadLiquidationSheets } = require('./liquidation-test-harness.cjs');

const liq = (id, controlNo) => [id, controlNo, 'owner', '0', 'SAVED'];
const receipt = (id, liquidationId) => [id, liquidationId, '2026-11-11', 'FUEL', 'MISC-FUEL', '100'];
const input = { date: '2026-11-11', description: 'fuel', category: 'MISC-FUEL', amount: 100, supplierName: 'PETRON', address: 'ADDRESS', noReceiptNumber: true, nonVatReason: 'Supplier is not VAT-registered' };
const setup = () => fakeSheets({
  liquidations: [liq('fti', 'CTRL-1'), liq('other', '')],
  receipts: [receipt('a', 'fti'), receipt('b', 'other'), ['', ''], receipt('c', 'fti')],
});

(async () => {
  {
    const { mapReceiptItemToRow } = loadLiquidationSheets(setup(), '\nexport { mapReceiptItemToRow };');
    const row = mapReceiptItemToRow({ ...input, receiptItemId: 'x', liquidationId: 'fti', ftiControlNo: 'CTRL-1', noReceiptNumber: true });
    assert.equal(row.length, 37);
    assert.deepEqual(row.slice(32, 34), ['CTRL-1', 'TRUE']);
    const text = mapReceiptItemToRow({ ...input, receiptItemId: 'x', liquidationId: 'fti', siNumber: '000123', tin: '000-111' });
    assert.equal(text[7], "'000123");
    assert.equal(text[19], "'000-111");
    assert.equal(text[9], '');
  }
  for (const [id, expected] of [['fti', 'CTRL-1'], ['other', '']]) {
    const fake = setup();
    await loadLiquidationSheets(fake).addReceiptItems(id, [{ ...input, ftiControlNo: 'FORGED' }], 'owner');
    assert.equal(fake.calls.append[0].range, 'ReceiptItems!A:AK');
    assert.equal(fake.calls.append[0].requestBody.values[0][32], expected);
    const replaced = setup();
    await loadLiquidationSheets(replaced).replaceReceiptItems(id, [{ ...input, ftiControlNo: 'FORGED' }], 'owner');
    assert.equal(replaced.calls.append[0].range, 'ReceiptItems!A:AK');
    assert.equal(replaced.calls.append[0].requestBody.values[0][32], expected);
  }
  for (const value of ['CTRL-2', '']) {
    const fake = setup();
    await loadLiquidationSheets(fake).updateLiquidationControlNo('fti', value, 'owner');
    assert.equal(fake.calls.batchUpdate.length, 1);
    assert.deepEqual(fake.calls.batchUpdate[0].requestBody.data, [
      { range: 'ReceiptItems!AG2', values: [[value]] },
      { range: 'ReceiptItems!AG5', values: [[value]] },
    ]);
  }
  console.log('Liquidation receipt column checks passed.');
})().catch((error) => { console.error(error); process.exit(1); });
