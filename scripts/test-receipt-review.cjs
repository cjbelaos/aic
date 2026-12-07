/* eslint-disable @typescript-eslint/no-require-imports -- Isolated test script. */
const assert = require('node:assert/strict');
const { load } = require('./liquidation-test-harness.cjs');
const { driveFileId, toReviewReceipt, clampIndex } = load('src/lib/receipt-review.ts');

assert.equal(driveFileId('https://drive.google.com/file/d/ABC_123-x/view?usp=drivesdk'), 'ABC_123-x');
assert.equal(driveFileId('https://drive.google.com/open?id=ABC_123-x'), 'ABC_123-x');
assert.equal(driveFileId(''), '');
assert.equal(driveFileId(undefined), '');
assert.equal(driveFileId('https://example.com/a.png'), '');

const link = 'https://drive.google.com/file/d/ABC/view';
assert.equal(toReviewReceipt({ receiptImageUrl: link, receiptPreviewUrl: '/api/images/drive/Z' }, 'k').imageSrc, '/api/images/drive/Z');
assert.equal(toReviewReceipt({ receiptImageUrl: link }, 'k').imageSrc, '/api/images/drive/ABC');
assert.equal(toReviewReceipt({}, 'k').imageSrc, '');
assert.equal(toReviewReceipt({ receiptImageUrl: link }, 'k').driveUrl, link);

const full = toReviewReceipt({
  date: '2026-12-01', description: 'FUEL', amount: 90, grossAmount: 100,
  siNumber: '1', orNumber: '2', drNumber: '3', crNumber: '4', bsNumber: '5', checkNo: '6', cvNo: '7',
}, 'k');
assert.deepEqual(full.numbers, [
  { label: 'SI', value: '1' }, { label: 'OR', value: '2' }, { label: 'DR', value: '3' },
  { label: 'CR', value: '4' }, { label: 'BI', value: '5' }, { label: 'Check', value: '6' }, { label: 'CV', value: '7' },
]);
assert.equal(full.amount, 100);
assert.equal(toReviewReceipt({ amount: 90 }, 'k').amount, 90);
assert.equal(toReviewReceipt({}, 'k').amount, 0);
assert.deepEqual(toReviewReceipt({ siNumber: '', orNumber: undefined }, 'k').numbers, []);

const blank = toReviewReceipt({}, 'k');
for (const field of ['supplierName', 'tin', 'address', 'refNo']) assert.equal(blank[field], '', field);
assert.equal(toReviewReceipt({ receiptIsImage: false }, 'k').isImage, false);
assert.equal(toReviewReceipt({}, 'k').isImage, true);

assert.equal(clampIndex(5, 3), 2);
assert.equal(clampIndex(-1, 3), 0);
assert.equal(clampIndex(0, 0), -1);
console.log('receipt-review: all passed');
