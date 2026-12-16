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

// The rename script picks the same invoices as the app, from raw sheet rows.
(async () => {
  const { pmsLinesByInvoice } = await import('./lib/service-invoice-pms.mjs');
  const invoice = (number, cells = {}) => Object.assign(Array(21).fill(''), { 0: number }, cells);
  const soItem = Object.assign(Array(26).fill(''), { 1: 'so1', 3: 'PMS' });
  const result = pmsLinesByInvoice({
    invoiceRows: [invoice('1', { 10: 'CON-1' }), invoice('2', { 11: '5' }), invoice('3', { 19: '{"manualCategories":["PMS"]}' }), invoice('4', { 19: 'COMPLETED' })],
    itemRows: [['1', 'PMS FOR THE MONTH OF SEPTEMBER 2026'], ['4', 'PMS APR 2026']],
    deliveryRows: [Object.assign(Array(19).fill(''), { 0: '5', 18: 'so1' })],
    orderItemRows: [soItem],
  }, { ...filters, ...domain });
  assert.deepEqual([...result], [['1', ['PMS FOR THE MONTH OF SEPTEMBER 2026']], ['2', []], ['3', []]]);
  console.log('service invoice PMS name tests passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
