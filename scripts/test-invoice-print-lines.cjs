/* eslint-disable @typescript-eslint/no-require-imports -- Plain Node test of the invoice printed-line limit. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const fixture = { exports: {} };
const output = ts.transpileModule(fs.readFileSync('src/lib/serviceInvoicePresentation.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
new Function('require', 'module', 'exports', output)(require, fixture, fixture.exports);
const { printOverflowMessage } = fixture.exports;

// Stand-in for the browser measurement: descriptions marked LONG take two lines.
const message = (list, context) => printOverflowMessage(list, context, (description) => (description.startsWith('LONG') ? 2 : 1));
const items = (count, description = 'PUMP') => Array.from({ length: count }, () => ({ description, quantity: 1, unitPrice: 1 }));

assert.equal(message(items(19)), '');
assert.match(message([...items(18), ...items(1, 'LONG')]), /needs 20 printed lines but only 19 fit/);
assert.match(message([...items(17), ...items(2, 'LONG')]), /needs 21 printed lines but only 19 fit/);
// The automatic "Service location" line takes space too.
assert.match(message(items(19), { version: 1, serviceCompanyName: 'ST. JAMES' }), /needs 20 printed lines/);
console.log('Invoice printed-line limit: OK');
