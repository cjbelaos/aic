/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS harness loads a TypeScript module. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const mod = { exports: {} };
new Function('require', 'module', 'exports', ts.transpileModule(fs.readFileSync('src/lib/serviceInvoiceTracker/withholding.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(require, mod, mod.exports);
const { withholdingHints, customerKey } = mod.exports;

const HEADER = [];
Object.assign(HEADER, { 3: 'Invoice No.', 4: 'Customer Name', 9: 'Total Amount', 12: 'Net Amount', 13: 'Paid Amount', 16: 'Payment Date' });
const pay = (no, total, paid, date, name = 'A INC.') => {
  const row = [];
  Object.assign(row, { 3: no, 4: name, 9: total, 12: total - total / 1.12 * 0.02, 13: paid, 16: date });
  return row;
};
const hint = (...rows) => withholdingHints([HEADER, ...rows])[customerKey('A INC.')];

// Paid = net amount (Metro Lemery 1822), 1% (Alabang 1486), 2% of the total (Mt. Carmel Clark), paid in full.
assert.deepEqual(hint(pay('1822', 12370, 12149.11, 46339)), { status: 'withholds', rate: 2, lastInvoiceNo: '1822' });
assert.deepEqual(hint(pay('1486', 23000, 22794.64, 46297)), { status: 'withholds', rate: 1, lastInvoiceNo: '1486' });
assert.deepEqual(hint(pay('0984', 17000, 16660, 46080)), { status: 'withholds', rate: 2, lastInvoiceNo: '0984' });
assert.deepEqual(hint(pay('1828', 36300, 36300, 46344)), { status: 'full', lastInvoiceNo: '1828' });

// Only the latest three count, by payment date and not by row order.
const full = [pay('4', 1000, 1000, 40), pay('3', 1000, 1000, 30), pay('2', 1000, 1000, 20)];
assert.equal(hint(...full, pay('1', 11200, 11000, 10)).status, 'full');
assert.equal(hint(pay('5', 11200, 11000, 50), ...full).status, 'mixed');
// Same payment date: the higher invoice number is later.
assert.equal(hint(pay('0999', 11200, 11000, 40), pay('1000', 11200, 11100, 40)).lastInvoiceNo, '1000');

// Lump sums, partials, text and unpaid rows say nothing.
assert.equal(hint(pay('1', 12500, 125000, 10), pay('2', 27000, 23445.54, 10), pay('3', 100, '100', 10), pay('4', 100, undefined, 10)), undefined);
// A row with no EWT cannot show whether the customer withholds.
const exempt = pay('5', 5000, 5000, 10); exempt[12] = 5000;
assert.equal(hint(exempt), undefined);
// Spellings of one customer share history.
assert.equal(hint(pay('6', 1000, 1000, 10, 'A  Inc ')).status, 'full');
// Moved columns stop the read.
assert.throws(() => withholdingHints([['Category'], pay('1', 1000, 1000, 10)]), /headers changed/);
console.log('withholding hint: ok');
