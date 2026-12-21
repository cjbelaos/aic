/* eslint-disable @typescript-eslint/no-require-imports -- Isolated TypeScript test harness. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const cache = {};
function load(file, mocks = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  new Function('require', 'module', 'exports', code)(id => id in mocks ? mocks[id] : require(id), mod, mod.exports);
  return mod.exports;
}
const D = 'src/lib/expenseAnalytics/';
const mod = (name, deps = {}) => cache[name] ??= load(D + name + '.ts', deps);
const money = () => mod('money');
const classify = () => mod('classify');
const periods = () => mod('periods', { '@/lib/liquidation-returns': load('src/lib/liquidation-returns.ts') });

function testMoney() {
  const { toCentavos, formatPeso } = money();
  assert.equal(toCentavos(0.1 + 0.2), 30);
  assert.equal(toCentavos('1,200.50'), 120050);
  assert.equal(toCentavos(''), 0);
  assert.equal(toCentavos(undefined), 0);
  assert.equal(toCentavos('abc'), null);
  assert.equal(toCentavos(-5), null);
  assert.equal(formatPeso(120050), '₱1,200.50');
  const { classifyReceipt } = classify();
  const misc = new Map([['FUEL', 'Fuel'], ['RFID', 'Toll / RFID'], ['PARK', 'Parking'], ['GAS2', 'Gasoline Premium'], ['EZ', 'Easy Toll']]);
  assert.equal(classifyReceipt('FUEL', misc).bucket, 'GAS');
  assert.equal(classifyReceipt('RFID', misc).bucket, 'TOLL');
  assert.deepEqual(classifyReceipt('PARK', misc), { bucket: 'MISC', miscCode: 'PARK', unclassified: false });
  assert.deepEqual(classifyReceipt('ZZZ', misc), { bucket: 'MISC', miscCode: 'ZZZ', unclassified: true });
  assert.equal(classifyReceipt('GAS2', misc).bucket, 'GAS');
  assert.equal(classifyReceipt('EZ', misc).bucket, 'TOLL');
}

function testPeriods() {
  const p = periods();
  assert.equal(p.toManilaDate('2026-12-05'), '2026-12-05');
  assert.equal(p.toManilaDate('2026-12-05 17:00:00'), '2026-12-06');
  assert.equal(p.toManilaDate('2026-12-05T17:00:00Z'), '2026-12-06');
  assert.equal(p.toManilaDate(''), null);
  assert.equal(p.toManilaDate('garbage'), null);
  assert.deepEqual(p.resolvePreset('THIS_MONTH', '2026-12-21'), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(p.resolvePreset('LAST_MONTH', '2026-12-21'), { from: '2026-11-01', to: '2026-11-30' });
  const dec = { from: '2026-12-01', to: '2026-12-31' };
  assert.deepEqual(p.comparisonRange(dec, 'PREVIOUS_PERIOD', '2026-12-21'), { from: '2026-11-01', to: '2026-11-21' });
  assert.deepEqual(p.comparisonRange({ from: '2026-11-01', to: '2026-11-30' }, 'PREVIOUS_PERIOD', '2026-12-21'), { from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual(p.comparisonRange(dec, 'PREVIOUS_YEAR', '2026-12-21'), { from: '2025-12-01', to: '2025-12-21' });
  assert.deepEqual(p.comparisonRange({ from: '2025-12-01', to: '2025-12-31' }, 'PREVIOUS_YEAR', '2026-12-21'), { from: '2024-12-01', to: '2024-12-31' });
  assert.equal(p.comparisonRange(dec, 'NONE', '2026-12-21'), null);
  const c = { from: '2026-01-01', to: '2026-01-31' };
  assert.deepEqual(p.comparisonRange(dec, 'CUSTOM', '2026-12-21', c), c);
}

const sections = [['money+classify', testMoney], ['periods', testPeriods]];
module.exports = { load, mod, sections };
if (require.main === module) {
  for (const [name, fn] of sections) { fn(); console.log('ok', name); }
  console.log('expense-analytics: all passed');
}
