/* eslint-disable @typescript-eslint/no-require-imports -- Plain Node test of PMS detection. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
function load(file) {
  const fixture = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', output)((id) => ['./serviceInvoiceTracking', './serviceInvoiceSummary'].includes(id) ? {} : id.startsWith('.') ? load(path.resolve(path.dirname(file), id.endsWith('.ts') ? id : `${id}.ts`)) : require(id), fixture, fixture.exports);
  return fixture.exports;
}
const domain = load('src/lib/salesOrders/domain.ts');
const filters = load('src/lib/serviceInvoiceFilters.ts');

const item = (salesOrderId, orderCategory, lineStatus = 'ACTIVE') => ({ salesOrderId, orderCategory, lineStatus });
const map = domain.orderCategoryMap([item('a', 'PMS'), item('a', 'Parts'), item('b', 'PMS'), item('b', 'Service'), item('c', 'PMS', 'CANCELLED')]);
assert.deepEqual([...map], [['a', 'Parts / PMS'], ['b', 'Service'], ['c', 'Uncategorized']]);
assert.equal(filters.isPmsCategory('PMS'), true);
assert.equal(filters.isPmsCategory('Parts / PMS'), true);
assert.equal(filters.isPmsCategory('PMS Supplies'), false);
assert.equal(filters.isPmsCategory('Uncategorized'), false);

console.log('service invoice PMS name tests passed');
