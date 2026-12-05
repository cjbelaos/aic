/* eslint-disable @typescript-eslint/no-require-imports -- Isolated validation harness. */
const assert = require('node:assert/strict');
const { load } = require('./liquidation-test-harness.cjs');
const { initialVatChoice, getVatChoiceError } = load('src/lib/liquidation-validation.ts');

assert.equal(initialVatChoice(), '');
assert.equal(initialVatChoice({ vat: 12 }), 'VAT');
assert.equal(initialVatChoice({ vat: 0 }), '', 'an existing non-VAT receipt asks again');
assert.equal(initialVatChoice({}), '');
assert.equal(getVatChoiceError(''), 'Choose VAT or Non-VAT for this receipt.');
assert.equal(getVatChoiceError('VAT'), null);
assert.equal(getVatChoiceError('NON_VAT'), null);
console.log('Liquidation VAT choice checks passed.');

const { getReceiptReviewFlags } = load('src/lib/liquidation-validation.ts');
assert.deepEqual(getReceiptReviewFlags({ vat: 12, siNumber: 'SI-1' }), []);
assert.deepEqual(getReceiptReviewFlags({ siNumber: 'SI-1' }), ['Non-VAT']);
assert.deepEqual(getReceiptReviewFlags({}), ['Non-VAT', 'No number']);
assert.deepEqual(getReceiptReviewFlags({ vat: 12 }), ['No number']);
console.log('Receipt review flag checks passed.');
