/* eslint-disable @typescript-eslint/no-require-imports -- Isolated TypeScript test harness. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const cache = {};
function load(file, mocks = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.React },
  }).outputText;
  new Function('require', 'module', 'exports', code)(id => id in mocks ? mocks[id] : require(id), mod, mod.exports);
  return mod.exports;
}
const D = 'src/lib/expenseAnalytics/';
const PREFIX = '@/lib/expenseAnalytics/';
const aliases = new Proxy({}, {
  has: (_, id) => typeof id === 'string' && (id.startsWith(PREFIX) || id === '@/lib/liquidation-returns'),
  get: (_, id) => id === '@/lib/liquidation-returns' ? (cache.ret ??= load('src/lib/liquidation-returns.ts')) : mod(id.slice(PREFIX.length)),
});
const mod = (name) => cache[name] ??= load(D + name + (fs.existsSync(D + name + '.tsx') ? '.tsx' : '.ts'), aliases);
const money = () => mod('money');
const classify = () => mod('classify');
const periods = () => mod('periods');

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


const liq = (o) => ({ liquidationId: 'L1', controlNo: '', userId: 'u1', totalAmount: 0, status: 'APPROVED', ...o });
const rc = (o) => ({ receiptItemId: 'r', liquidationId: 'L1', date: '2026-12-01', description: 'x', category: 'PARK', amount: 0, receiptImageUrl: 'img', ...o });
function fx() {
  return {
    users: [
      { userId: 'u1', fullName: 'Ana', departmentId: 1, active: true },
      { userId: 'u2', fullName: 'Ben', departmentId: 2, active: true },
    ],
    misc: [{ code: 'FUEL', description: 'Fuel' }, { code: 'RFID', description: 'Toll / RFID' }, { code: 'PARK', description: 'Parking' }],
    ftiRequests: [{ controlNo: 'CTRL-1', userId: 'u1', status: 'APPROVED', dateCreated: '2026-11-28', totalAmount: 1000 }],
    liquidations: [
      liq({ liquidationId: 'L1', controlNo: 'CTRL-1', totalAmount: 1000, totalAmountRequested: 1000, approvedDate: '2026-12-05 02:00:00', createdAt: '2026-12-01 01:00:00' }),
      liq({ liquidationId: 'L2', totalAmount: 300, totalAmountRequested: 300, approvedDate: '2026-12-06 02:00:00', createdAt: '2026-12-02 01:00:00' }),
    ],
    receipts: [
      rc({ receiptItemId: 'r1', liquidationId: 'L1', date: '2026-11-30', category: 'FUEL', amount: 800 }),
      rc({ receiptItemId: 'r2', liquidationId: 'L1', date: '2026-12-01', category: 'PARK', amount: 200 }),
      rc({ receiptItemId: 'r3', liquidationId: 'L2', date: '2026-12-02', category: 'PARK', amount: 300 }),
    ],
  };
}
const filt = (o = {}) => ({ departmentIds: [], range: { from: '2026-12-01', to: '2026-12-31' }, basis: 'RECEIPT', source: 'ALL', ...o });
const model = () => mod('model');

function testModel() {
  const m = model();
  const input = fx();
  const { rows, quality } = m.buildRows(input, 'ALL');
  assert.equal(quality.unresolvedOwners, 0);
  const tot = (f) => m.selectRows(rows, filt(f)).approved.reduce((a, r) => a + r.centavos, 0);
  assert.equal(tot({ source: 'FTI' }), 20000);
  assert.equal(tot({ source: 'FTI', basis: 'APPROVAL' }), 100000);
  assert.equal(tot({}), 50000);
  const sel = m.selectRows(rows, filt()).approved;
  for (const by of ['EMPLOYEE', 'CATEGORY', 'MONTH', 'FTI']) {
    const g = m.groupRows(sel, by);
    assert.equal(g.reduce((a, n) => a + n.centavos, 0), 50000, by);
    assert.equal(g.reduce((a, n) => a + n.receiptCount, 0), 2, by);
  }
  assert.ok(m.groupRows(sel, 'FTI').some((n) => n.key === 'OTHER:L2'));
  assert.equal(m.summarize(sel).distinctFtiCount, 1);
  // employee grouping: Employee -> Miscellaneous -> PARK -> receipts
  const emp = m.groupRows(sel, 'EMPLOYEE')[0];
  assert.equal(emp.children[0].label, 'Miscellaneous');
  assert.equal(emp.children[0].children[0].key, 'PARK');
  assert.equal(emp.children[0].children[0].receipts.length, 2);
  // receipt-basis November only sees the fuel receipt of an approved-in-December liquidation
  const nov = m.selectRows(rows, filt({ range: { from: '2026-11-01', to: '2026-11-30' } })).approved;
  assert.deepEqual(nov.map((r) => r.receiptItemId), ['r1']);
  // unresolved owner (missing from users) is excluded and counted
  const miss = fx(); miss.users = miss.users.filter((u) => u.userId !== 'u1');
  const r2 = m.buildRows(miss, [1]);
  assert.equal(r2.rows.length, 0);
  assert.equal(r2.quality.unresolvedOwners, 1);
  // department scope
  assert.equal(m.buildRows(fx(), [2]).rows.length, 0);
  // unknown code stays in totals, drafts and rejected handled, missing basis date counted
  const x = fx();
  x.receipts.push(rc({ receiptItemId: 'r4', liquidationId: 'L2', category: 'ZZZ', amount: 50, date: '2026-12-03' }));
  x.liquidations.push(liq({ liquidationId: 'L3', status: 'SAVED' }), liq({ liquidationId: 'L4', status: 'REJECTED', approvedDate: '' }));
  x.receipts.push(rc({ receiptItemId: 'r5', liquidationId: 'L3', amount: 999 }), rc({ receiptItemId: 'r6', liquidationId: 'L4', amount: 70 }));
  const b = m.buildRows(x, 'ALL').rows;
  const s1 = m.selectRows(b, filt());
  assert.equal(s1.approved.find((r) => r.receiptItemId === 'r4').unclassified, true);
  assert.equal(s1.approved.reduce((a, r) => a + r.centavos, 0), 55000);
  assert.deepEqual(s1.rejected.map((r) => r.receiptItemId), ['r6']);
  assert.ok(!b.some((r) => r.receiptItemId === 'r5'));
  assert.equal(m.selectRows(b, filt({ basis: 'APPROVAL' })).excludedMissingDate, 1);
  // bad amounts never become NaN
  const bad = fx(); bad.receipts.push(rc({ receiptItemId: 'r7', amount: 'abc' }), rc({ receiptItemId: 'r8', amount: '' }));
  const rb = m.buildRows(bad, 'ALL');
  assert.equal(rb.quality.badAmounts, 1);
  assert.equal(rb.rows.find((r) => r.receiptItemId === 'r8').centavos, 0);
  // 0.1 + 0.2 drift
  const dr = fx(); dr.receipts = [rc({ receiptItemId: 'a', amount: 0.1 }), rc({ receiptItemId: 'b', amount: 0.2 })];
  assert.equal(m.summarize(m.buildRows(dr, 'ALL').rows).totalCentavos, 30);
  // filters: search, employee
  assert.equal(m.selectRows(rows, filt({ search: 'zzz' })).approved.length, 0);
  assert.equal(m.selectRows(rows, filt({ employeeIds: ['u2'] })).approved.length, 0);
}

function testBudget() {
  const b = mod('budget');
  const dec = filt({ source: 'FTI' });
  let p = b.budgetVsActual(fx(), dec, 'ALL');
  assert.equal(p.lines.length, 1);
  assert.deepEqual([p.lines[0].key, p.lines[0].requestedCentavos, p.lines[0].actualCentavos, p.lines[0].overrunCentavos], ['CTRL-1', 100000, 100000, 0]);
  assert.equal(p.utilizationPct, 100);
  // second approved liquidation on the same control number: still one comparison
  const x = fx();
  x.liquidations.push(liq({ liquidationId: 'L3', controlNo: 'CTRL-1', approvedDate: '2026-12-08 02:00:00' }));
  x.receipts.push(rc({ receiptItemId: 'r9', liquidationId: 'L3', amount: 150 }));
  p = b.budgetVsActual(x, dec, 'ALL');
  assert.equal(p.lines.length, 1);
  assert.equal(p.lines[0].actualCentavos, 115000);
  assert.equal(p.lines[0].overrunCentavos, 15000);
  // Other: per liquidation
  p = b.budgetVsActual(fx(), filt({ source: 'OTHER' }), 'ALL');
  assert.deepEqual([p.lines[0].key, p.lines[0].requestedCentavos, p.lines[0].actualCentavos], ['L2', 30000, 30000]);
  // missing FTI: actual kept, no budget, excluded from utilization
  const m = fx(); m.ftiRequests = [];
  p = b.budgetVsActual(m, dec, 'ALL');
  assert.equal(p.actualCentavos, 100000);
  assert.equal(p.lines[0].requestedCentavos, null);
  assert.equal(p.excluded.missingFti, 1);
  assert.equal(p.utilizationPct, null);
  // zero requested never infinite
  const z = fx(); z.liquidations[1].totalAmountRequested = 0;
  p = b.budgetVsActual(z, filt({ source: 'OTHER' }), 'ALL');
  assert.equal(p.excluded.zeroRequested, 1);
  assert.equal(p.utilizationPct, null);
  // category / search filters do not change the panel
  assert.deepEqual(b.budgetVsActual(fx(), filt({ source: 'FTI', categories: ['FUEL'], search: 'zzz' }), 'ALL'), b.budgetVsActual(fx(), dec, 'ALL'));
  // ambiguous: liquidation owner differs from FTI owner
  const a = fx(); a.liquidations[0].userId = 'u2';
  p = b.budgetVsActual(a, dec, 'ALL');
  assert.deepEqual(p.flags.ambiguous, ['CTRL-1']);
  assert.equal(p.utilizationPct, null);
  // returns
  const r = fx();
  r.liquidations = [
    liq({ liquidationId: 'A', totalAmountRequested: 1000, totalAmount: 600, approvedDate: '2026-12-05 02:00:00' }),
    liq({ liquidationId: 'B', totalAmountRequested: 1000, totalAmount: 600, approvedDate: '2026-12-05 02:00:00', returnDate: '2026-12-07', returnEvidenceFileId: 'f' }),
    liq({ liquidationId: 'C', totalAmountRequested: 1000, totalAmount: 600, approvedDate: '2026-12-05 02:00:00', returnDate: '2026-12-07' }),
    liq({ liquidationId: 'D', totalAmountRequested: 1000, totalAmount: 600, approvedDate: '2026-12-05 02:00:00', returnAmountUnavailable: true }),
    liq({ liquidationId: 'E', totalAmountRequested: 1000, totalAmount: 1000, approvedDate: '2026-12-05 02:00:00' }),
  ];
  const rp = b.cashReturns(r, filt(), 'ALL');
  const st = Object.fromEntries(rp.lines.map((l) => [l.liquidationId, l.state]));
  assert.deepEqual(st, { A: 'UNRECORDED', B: 'RETURNED', C: 'UNRECORDED', D: 'UNAVAILABLE', E: 'NOT_APPLICABLE' });
  assert.equal(rp.dueCentavos, 80000);
  // repeated advance on one FTI is suppressed
  const q = fx(); q.liquidations.push(liq({ liquidationId: 'L3', controlNo: 'CTRL-1', totalAmountRequested: 1000, totalAmount: 600, approvedDate: '2026-12-08 02:00:00' }));
  assert.ok(b.cashReturns(q, dec, 'ALL').lines.every((l) => l.state === 'UNAVAILABLE'));
}

function testInsights() {
  const i = mod('insights'), m = model(), b = mod('budget');
  assert.deepEqual(i.compare(500, 0), { change: 500, pct: null });
  assert.deepEqual(i.compare(150, 100), { change: 50, pct: 50 });
  assert.deepEqual(i.compare(50, 100), { change: -50, pct: -50 });
  const input = fx();
  const { rows } = m.buildRows(input, 'ALL');
  const cur = m.selectRows(rows, filt({ basis: 'APPROVAL' })).approved;
  const budget = b.budgetVsActual(input, filt(), 'ALL'), returns = b.cashReturns(input, filt(), 'ALL');
  const ins = i.buildInsights({ current: cur, baseline: null, budget, returns });
  const byId = Object.fromEntries(ins.map((x) => [x.id, x]));
  assert.match(byId.TOP_SPENDER.text, /Ana/);
  assert.match(byId.TOP_CATEGORY.text, /Fuel|Parking/); // descriptions, not codes
  assert.match(byId.FUEL_SHARE.text, /61\.5%/); // 800 of 1300
  assert.ok(!byId.MOVEMENT);
  assert.ok(ins.every((x) => x.supportingReceiptIds.length > 0));
  const withBase = i.buildInsights({ current: cur, baseline: [], budget, returns });
  assert.match(withBase.find((x) => x.id === 'MOVEMENT').text, /no baseline/);
  // audit flags
  const a = [
    { receiptItemId: 'a', date: '2026-12-01', centavos: 100, references: ['SI-1'], imageUrl: 'x' },
    { receiptItemId: 'b', date: '2026-12-01', centavos: 100, references: ['si-1'], imageUrl: '' },
    { receiptItemId: 'c', date: '2026-12-02', centavos: 100, references: ['SI-1'], imageUrl: 'x' },
    { receiptItemId: 'd', date: '2026-12-01', centavos: 100, references: [], imageUrl: 'x' },
    { receiptItemId: 'e', date: '2026-12-01', centavos: 100, references: [], imageUrl: 'x' },
  ];
  const flags = i.auditFlags(a);
  assert.deepEqual(flags.filter((f) => f.kind === 'MISSING_IMAGE').map((f) => f.receiptItemIds[0]), ['b']);
  const dup = flags.filter((f) => f.kind === 'DUPLICATE_REFERENCE');
  assert.equal(dup.length, 1);
  assert.deepEqual(dup[0].receiptItemIds, ['a', 'b']);
}

function testAccess() {
  const { resolveExpenseScope: r } = mod('access');
  assert.equal(r({ superAdmin: true, positionTitle: '', departmentId: 1 }), 'ALL');
  for (const t of ['CEO', 'CFO', 'COO', 'Chief Financial Officer']) assert.equal(r({ superAdmin: false, positionTitle: t, departmentId: 9 }), 'ALL');
  assert.deepEqual(r({ superAdmin: false, positionTitle: 'Manager', departmentId: 1 }), { departmentIds: [1] });
  for (const t of ['Technician', '', 'Sales Rep']) assert.equal(r({ superAdmin: false, positionTitle: t, departmentId: 1 }), null);
  const { buildReport } = mod('report');
  const base = { input: fx(), today: '2026-12-21', comparison: 'PREVIOUS_PERIOD', isSuperAdmin: false, filters: filt() };
  assert.equal(buildReport({ ...base, scope: { departmentIds: [1] } }).summary.totalCentavos, 50000);
  const other = buildReport({ ...base, scope: { departmentIds: [1] }, filters: filt({ departmentIds: [2] }) });
  assert.equal(other.summary.totalCentavos, 0);
  assert.equal(other.receipts.length, 0);
  assert.equal(buildReport({ ...base, scope: { departmentIds: [2] } }).summary.totalCentavos, 0);
  const all = buildReport({ ...base, scope: 'ALL', isSuperAdmin: true });
  assert.ok(all.quality);
  assert.equal(buildReport({ ...base, scope: 'ALL' }).quality, undefined);
  // previous period is Nov 1-21 (elapsed days), so the Nov 30 receipt is outside it: zero baseline, no percentage
  assert.equal(all.previous.totalCentavos, 0);
  assert.deepEqual(all.compare.totalCentavos, { change: 50000, pct: null });
  const none = buildReport({ ...base, scope: 'ALL', comparison: 'NONE' });
  assert.equal(none.previous, null);
}

function testReview() {
  const b = mod('budget'), m = model(), { resolveExpenseScope: r } = mod('access');
  // Important 2: another department's liquidation on the same FTI never leaks into a scoped budget panel
  const x = fx();
  x.liquidations.push(liq({ liquidationId: 'L9', controlNo: 'CTRL-1', userId: 'u2', approvedDate: '2026-12-08 02:00:00' }));
  x.receipts.push(rc({ receiptItemId: 'r9', liquidationId: 'L9', amount: 700 }));
  const scoped = b.budgetVsActual(x, filt({ source: 'FTI' }), [1]);
  assert.equal(scoped.actualCentavos, 100000);
  assert.deepEqual(scoped.flags.ambiguous, ['CTRL-1']);
  assert.equal(scoped.utilizationPct, null);
  assert.equal(b.budgetVsActual(x, filt({ source: 'FTI' }), 'ALL').actualCentavos, 170000);
  // Important 3: only an exact "Manager" title gets department access
  for (const t of ['Assistant Manager', 'Project Manager', 'Account Manager']) assert.equal(r({ superAdmin: false, positionTitle: t, departmentId: 1 }), null);
  // Important 4: month grouping follows the date basis
  const { rows } = m.buildRows(fx(), 'ALL');
  const approval = m.selectRows(rows, filt({ basis: 'APPROVAL' })).approved;
  const months = m.groupRows(approval, 'MONTH', 'APPROVAL');
  assert.deepEqual(months.map((n) => [n.key, n.centavos]), [['2026-12', 130000]]);
  assert.equal(m.groupRows(approval, 'MONTH').length, 2); // default stays receipt date
}

function reportFor(f, scope = 'ALL') {
  return mod('report').buildReport({ input: fx(), filters: filt(f), scope, today: '2026-12-21', comparison: 'PREVIOUS_PERIOD', isSuperAdmin: true, now: new Date('2026-12-21T01:00:00Z') });
}
function testExportTables() {
  const x = mod('exportTables');
  const ids = x.SECTIONS.map((s) => s.id);
  const model = reportFor({ basis: 'APPROVAL' });
  const tables = x.buildExportTables(model, ids);
  assert.deepEqual(tables.map((t) => t.sheet), ['Executive Summary', 'Employee Breakdown', 'Gas Expenses', 'Toll Expenses', 'Miscellaneous Matrix', 'Monthly Trends', 'Period Comparison', 'Budget vs Actual', 'Cash Returns', 'Audit Exceptions', 'FTI Breakdown', 'Detailed Transactions']);
  const by = Object.fromEntries(tables.map((t) => [t.id, t]));
  const total = model.summary.totalCentavos;
  assert.equal(total, 130000);
  assert.equal(by.TRANSACTIONS.totals[5], total);
  assert.equal(by.EMPLOYEE.totals[2], total);
  assert.equal(by.FTI.totals[2], total);
  assert.equal(by.TRENDS.totals[2], total);
  assert.equal(by.GAS.totals[2] + by.TOLL.totals[2] + by.MISC_MATRIX.totals.at(-1), total);
  assert.equal(by.EXECUTIVE_SUMMARY.rows[0][1], total);
  assert.ok(by.EXECUTIVE_SUMMARY.notes.some((n) => n.startsWith('Insight:')));
  assert.ok(by.EXECUTIVE_SUMMARY.notes.some((n) => n.includes('Generated: 2026-12-21T01:00:00.000Z')));
  assert.ok(by.BUDGET.notes[0].includes('whole liquidations by approval date') || by.BUDGET.notes[0].includes('Whole liquidations by approval date'));
  assert.equal(by.COMPARISON.rows[0][4], null); // zero baseline: no percentage
  assert.ok(!by.TRANSACTIONS.columns.some((c) => c.header === 'Receipt link'));
  const linked = x.buildExportTables(model, ['TRANSACTIONS'], { receiptLinks: true })[0];
  assert.ok(linked.columns.some((c) => c.header === 'Receipt link'));
  assert.equal(linked.rows[0].length, linked.columns.length);
  // empty selection: headers, zero totals, no NaN
  const empty = reportFor({ range: { from: '2020-01-01', to: '2020-01-31' } });
  const et = x.buildExportTables(empty, ids);
  assert.equal(et.length, 12);
  assert.equal(JSON.stringify(et).includes('NaN'), false);
  assert.equal(et.find((t) => t.id === 'TRANSACTIONS').totals[5], 0);
  // section subset keeps spec order
  assert.deepEqual(x.buildExportTables(model, ['TRANSACTIONS', 'GAS']).map((t) => t.id), ['GAS', 'TRANSACTIONS']);
}

async function testXlsx() {
  const ExcelJS = require('exceljs');
  const x = mod('exportXlsx'), tb = mod('exportTables');
  for (const lead of ['=', '+', '-', '@']) assert.equal(x.safeText(`${lead}HYPERLINK(1)`), `'${lead}HYPERLINK(1)`);
  assert.equal(x.safeText('Ana'), 'Ana');
  const input = fx();
  input.receipts.push(rc({ receiptItemId: 'r10', liquidationId: 'L2', description: '=1+1', amount: 10, date: '2026-12-04' }));
  const model = mod('report').buildReport({ input, filters: filt({ basis: 'APPROVAL' }), scope: 'ALL', today: '2026-12-21', comparison: 'PREVIOUS_PERIOD', isSuperAdmin: false, now: new Date('2026-12-21T01:00:00Z') });
  const tables = tb.buildExportTables(model, tb.SECTIONS.map((s) => s.id));
  const buf = await x.renderXlsx(tables, { title: 'Expense Analytics', generatedAt: model.generatedAt, filterLines: tb.effectiveFilterLines(model) });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  assert.deepEqual(wb.worksheets.map((w) => w.name), tb.SECTIONS.map((s) => s.sheet));
  const tx = wb.getWorksheet('Detailed Transactions');
  assert.ok(tx.views[0].ySplit >= 1 && tx.views[0].state === 'frozen');
  const text = (ws) => { const out = []; ws.eachRow((r) => r.eachCell((c) => out.push(c.value))); return out; };
  for (const ws of wb.worksheets) assert.ok(text(ws).some((v) => String(v).includes('Generated: 2026-12-21T01:00:00.000Z')), ws.name);
  // peso cells are numbers; the formula-looking description is inert text
  const cells = [];
  tx.eachRow((r) => r.eachCell((c) => cells.push(c)));
  const desc = cells.find((c) => typeof c.value === 'string' && c.value.includes('=1+1'));
  assert.equal(desc.value, "'=1+1");
  assert.equal(typeof desc.value, 'string');
  const amounts = cells.filter((c) => c.numFmt && c.numFmt.includes('#,##0.00'));
  assert.ok(amounts.length > 0 && amounts.every((c) => typeof c.value === 'number'));
  assert.ok(amounts.some((c) => c.value === 10)); // 1000 centavos stored as 10, numerically
}

async function testPdf() {
  const tb = mod('exportTables');
  const model = reportFor({ basis: 'APPROVAL' });
  const ids = tb.SECTIONS.map((s) => s.id);
  const meta = { title: 'Expense Analytics', generatedAt: model.generatedAt, filterLines: tb.effectiveFilterLines(model), trend: model.groups.MONTH.map((n) => ({ label: n.label, centavos: n.centavos })) };
  const pdf = await mod('exportPdf').renderPdf(tb.buildExportTables(model, ids), meta);
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  assert.ok(pdf.length > 2048);
  // empty data and a long table (page breaks, repeated header) do not throw
  const empty = reportFor({ range: { from: '2020-01-01', to: '2020-01-31' } });
  await mod('exportPdf').renderPdf(tb.buildExportTables(empty, ids), meta);
  const big = reportFor({ basis: 'APPROVAL' });
  big.receipts = Array.from({ length: 200 }, (_, i) => ({ ...big.receipts[0], receiptItemId: 'b' + i, description: 'Row ' + i }));
  const long = await mod('exportPdf').renderPdf(tb.buildExportTables(big, ['TRANSACTIONS']), meta);
  assert.ok(long.length > pdf.length / 4);
}

function testRequests() {
  const { parseReportParams: parse } = mod('requestParams'), { resolveSelection: pick } = mod('exportSelection');
  const q = (s) => new URLSearchParams(s);
  assert.equal(parse(q('from=2026-12-31&to=2026-12-01'), '2026-12-21').ok, false);
  assert.equal(parse(q('basis=NOPE'), '2026-12-21').ok, false);
  assert.equal(parse(q('comparison=CUSTOM'), '2026-12-21').ok, false);
  assert.equal(parse(q('departments=1,x'), '2026-12-21').ok, false);
  const d = parse(q(''), '2026-12-21');
  assert.deepEqual([d.ok, d.filters.range.from, d.filters.basis, d.comparison], [true, '2026-12-01', 'RECEIPT', 'PREVIOUS_PERIOD']);
  assert.equal(pick('complete', '', []).length, 12);
  assert.equal(pick('custom', '', ['GAS', 'NOPE']), null);
  assert.equal(pick('custom', '', []), null);
  assert.equal(pick('bogus', '', []), null);
  assert.deepEqual(pick('custom', '', ['TRANSACTIONS', 'GAS']), ['GAS', 'TRANSACTIONS']);
  assert.deepEqual(pick('current', 'budget', []), ['BUDGET', 'RETURNS']);
  assert.deepEqual(pick('current', 'summary', []), ['EXECUTIVE_SUMMARY', 'TRENDS', 'COMPARISON']);
}

const SHARE = () => ({
  departmentIds: [1], range: { from: '2026-12-01', to: '2026-12-31' }, defaultRange: { from: '2026-12-01', to: '2026-12-31' },
  basis: 'RECEIPT', source: 'ALL', comparison: 'NONE', allowPeriodChange: false, grouping: 'EMPLOYEE',
  employeeDetail: true, descriptions: true, receipts: false, receiptLinks: false, excel: true, pdf: true, print: true,
});
function testShareCore() {
  const c = mod('sharing/core');
  const t1 = c.generateToken(), t2 = c.generateToken();
  assert.match(t1, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(t1, t2);
  assert.match(c.digestToken(t1), /^[0-9a-f]{64}$/);
  assert.notEqual(c.digestToken(t1), c.digestToken(t2));
  const now = new Date('2026-12-21T00:00:00Z');
  assert.equal(c.defaultExpiry('SNAPSHOT', now).toISOString(), '2026-12-28T00:00:00.000Z');
  assert.equal(c.defaultExpiry('LIVE', now).toISOString(), '2026-12-28T00:00:00.000Z');
  assert.equal(c.defaultExpiry('EXECUTIVE', now).toISOString(), '2027-01-20T00:00:00.000Z');
  const masked = c.maskInput(fx(), { ...SHARE(), employeeDetail: false, descriptions: false });
  assert.deepEqual(masked.users.map((u) => u.fullName), ['Employee 1', 'Employee 2']);
  assert.ok(masked.users.every((u) => !['u1', 'u2'].includes(u.userId)));
  assert.ok(masked.liquidations.every((l) => !['u1', 'u2'].includes(l.userId)));
  assert.ok(masked.receipts.every((r) => r.description === ''));
  assert.equal(c.maskInput(fx(), SHARE()).users[0].fullName, 'Ana');
  const model = reportFor({});
  model.quality = { unresolvedOwners: 1, badAmounts: 1 };
  const clean = c.sanitizeModel(model, SHARE());
  assert.equal(clean.quality, undefined);
  assert.ok(clean.receipts.every((r) => r.imageUrl === '[hidden]'));
  assert.ok(c.sanitizeModel(model, { ...SHARE(), receiptLinks: true }).receipts.every((r) => r.imageUrl === '[hidden]')); // raw Drive URLs never leave
  const s = SHARE();
  assert.equal(c.checkRequestedScope(s, { departmentIds: [2] }), false);
  assert.equal(c.checkRequestedScope(s, { range: { from: '2026-11-30', to: '2026-12-05' } }), false);
  assert.equal(c.checkRequestedScope(s, { range: { from: '2026-12-05', to: '2026-12-01' } }), false);
  assert.equal(c.checkRequestedScope(s, { departmentIds: [1], range: { from: '2026-12-05', to: '2026-12-10' } }), true);
}

function memRepo() {
  const rows = [];
  return {
    rows,
    insert: async (r) => { rows.push(structuredClone(r)); },
    byDigest: async (d) => rows.find((r) => r.tokenDigest === d) ?? null,
    byId: async (id) => rows.find((r) => r.id === id) ?? null,
    list: async (c) => rows.filter((r) => c === 'ALL' || r.creatorId === c),
    update: async (id, patch) => Object.assign(rows.find((r) => r.id === id), patch),
    recordView: async (id, at) => { const r = rows.find((x) => x.id === id); r.viewCount++; r.firstViewedAt ??= at; r.lastViewedAt = at; },
  };
}
async function testShareService() {
  const sv = mod('sharing/service');
  let current = fx(), scope = { departmentIds: [1] }, clock = new Date('2026-12-21T00:00:00Z'), n = 0;
  const repo = memRepo();
  const deps = { repo, now: () => clock, creatorScope: async () => scope, loadInput: async () => structuredClone(current), today: () => '2026-12-21', newId: () => 'id' + ++n };
  const creator = { userId: 'u1', scope: { departmentIds: [1] } };
  const mk = (mode, extra = {}) => sv.createShare(deps, creator, { name: 'Dec', mode, settings: { ...SHARE(), ...extra } });

  const live = await mk('LIVE');
  assert.equal(JSON.stringify(repo.rows).includes(live.token), false); // only the digest is stored
  let r = await sv.resolveShare(deps, live.token);
  assert.equal(r.ok, true);
  assert.equal(r.model.summary.totalCentavos, 50000);
  assert.equal(repo.rows[0].viewCount, 1);
  assert.deepEqual(await sv.resolveShare(deps, 'x'.repeat(43)), { ok: false });
  assert.deepEqual(await sv.resolveShare(deps, ''), { ok: false });

  // a Manager cannot create for a department outside their scope
  await assert.rejects(() => sv.createShare(deps, creator, { name: 'x', mode: 'LIVE', settings: { ...SHARE(), departmentIds: [1, 2] } }), /scope/);

  // snapshot stays fixed, live changes
  const snap = await mk('SNAPSHOT');
  current.receipts.push(rc({ receiptItemId: 'r11', liquidationId: 'L2', amount: 100, date: '2026-12-03' }));
  assert.equal((await sv.resolveShare(deps, snap.token)).model.summary.totalCentavos, 50000);
  assert.equal((await sv.resolveShare(deps, live.token)).model.summary.totalCentavos, 60000);
  current = fx();

  // scope: refused, not clamped
  const exec = await mk('EXECUTIVE', { allowPeriodChange: true });
  assert.equal((await sv.resolveShare(deps, live.token, { departmentIds: [1] })).ok, false); // LIVE cannot pick departments
  assert.equal((await sv.resolveShare(deps, live.token, { range: { from: '2026-12-01', to: '2026-12-05' } })).ok, false); // period change not allowed
  assert.equal((await sv.resolveShare(deps, exec.token, { departmentIds: [2] })).ok, false);
  assert.equal((await sv.resolveShare(deps, exec.token, { range: { from: '2026-11-01', to: '2026-12-05' } })).ok, false);
  const ok = await sv.resolveShare(deps, exec.token, { departmentIds: [1], range: { from: '2026-12-01', to: '2026-12-02' } });
  assert.equal(ok.ok, true);
  assert.equal(ok.model.summary.totalCentavos, 50000); // Dec 1-2 receipts: 200 + 300 pesos

  // a department added later never appears; widening the creator's scope does not widen the link
  scope = 'ALL';
  const widened = await sv.resolveShare(deps, live.token);
  assert.equal(widened.ok, true);
  assert.deepEqual(widened.model.filters.departmentIds, [1]);
  scope = { departmentIds: [1] };

  // creator loses access: fails closed
  scope = null;
  assert.equal((await sv.resolveShare(deps, live.token)).ok, false);
  assert.equal((await sv.resolveShare(deps, snap.token)).ok, false);
  scope = { departmentIds: [1] };
  scope = { departmentIds: [2] };
  assert.equal((await sv.resolveShare(deps, live.token)).ok, false); // frozen departments no longer overlap
  scope = { departmentIds: [1] };

  // expiry, revoke, regenerate
  const short = await sv.createShare(deps, creator, { name: 's', mode: 'LIVE', settings: SHARE() });
  clock = new Date('2026-12-29T00:00:00Z'); // past the 7-day default
  assert.equal((await sv.resolveShare(deps, short.token)).ok, false);
  const forever = await sv.createShare(deps, creator, { name: 'f', mode: 'LIVE', settings: SHARE(), expiresAt: 'NONE' });
  assert.equal(forever.record.expiresAt, null);
  assert.equal((await sv.resolveShare(deps, forever.token)).ok, true);
  await sv.extendShare(deps, short.record.id, creator, '2027-01-30T00:00:00Z');
  assert.equal((await sv.resolveShare(deps, short.token)).ok, true);
  const next = await sv.regenerateShare(deps, short.record.id, creator);
  assert.equal((await sv.resolveShare(deps, short.token)).ok, false);
  assert.equal((await sv.resolveShare(deps, next.token)).ok, true);
  await sv.revokeShare(deps, short.record.id, creator);
  assert.equal((await sv.resolveShare(deps, next.token)).ok, false);
  await assert.rejects(() => sv.regenerateShare(deps, short.record.id, creator), /revoked/);

  // only the creator (or an all-access user) can manage a link
  await assert.rejects(() => sv.revokeShare(deps, live.record.id, { userId: 'u2', scope: { departmentIds: [2] } }), /not found/);
  await sv.revokeShare(deps, live.record.id, { userId: 'boss', scope: 'ALL' });
  assert.equal((await sv.resolveShare(deps, live.token)).ok, false);

  // masking reaches the model: no real names or ids
  const masked = await sv.createShare(deps, creator, { name: 'm', mode: 'SNAPSHOT', settings: { ...SHARE(), employeeDetail: false, descriptions: false } });
  const json = JSON.stringify(masked.record.snapshot);
  assert.equal(/Ana|Ben|"u1"|"u2"/.test(json), false);
}

function testDriveId() {
  const { driveFileId } = load(D + 'sharing/http.ts', { 'next/server': { NextResponse: {} } });
  assert.equal(driveFileId('https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view?usp=drivesdk'), '1AbCdEfGhIjKlMn');
  assert.equal(driveFileId('https://drive.google.com/open?id=1AbCdEfGhIjKlMn'), '1AbCdEfGhIjKlMn');
  assert.equal(driveFileId('https://example.com/x.png'), null);
  assert.equal(driveFileId(''), null);
}

async function testReviewFixesC() {
  const c = mod('sharing/core'), sv = mod('sharing/service');
  // settings are whitelisted and type-checked
  const ok = c.parseShareSettings({ ...SHARE(), extra: 'x' });
  assert.ok(ok && !('extra' in ok));
  assert.equal(c.parseShareSettings({ ...SHARE(), receiptLinks: 'false' }), null);
  assert.equal(c.parseShareSettings({ ...SHARE(), departmentIds: '5' }), null);
  assert.equal(c.parseShareSettings({ ...SHARE(), departmentIds: [] }), null);
  assert.equal(c.parseShareSettings({ ...SHARE(), range: { from: 'x', to: '2026-12-31' } }), null);
  assert.equal(c.parseShareSettings({ ...SHARE(), basis: 'NOPE' }), null);
  assert.equal(c.parseShareSettings({ ...SHARE(), comparison: 'CUSTOM' }), null);
  assert.equal(c.parseShareSettings(null), null);
  // a snapshot fails closed when the creator loses one of its departments
  let scope = 'ALL';
  const repo = memRepo(), clock = new Date('2026-12-21T00:00:00Z');
  const deps = { repo, now: () => clock, creatorScope: async () => scope, loadInput: async () => fx(), today: () => '2026-12-21', newId: () => 'id1' };
  const snap = await sv.createShare(deps, { userId: 'boss', scope: 'ALL' }, { name: 's', mode: 'SNAPSHOT', settings: { ...SHARE(), departmentIds: [1, 2] } });
  assert.equal((await sv.resolveShare(deps, snap.token)).ok, true);
  scope = { departmentIds: [1] };
  assert.equal((await sv.resolveShare(deps, snap.token)).ok, false);
  // comparison never reaches before the permitted range
  scope = 'ALL';
  const live = await sv.createShare(deps, { userId: 'boss', scope: 'ALL' }, { name: 'l', mode: 'LIVE', settings: { ...SHARE(), comparison: 'PREVIOUS_PERIOD' } });
  const model = (await sv.resolveShare(deps, live.token)).model;
  assert.equal(model.previous, null);
  assert.equal(model.comparison.mode, 'NONE');
}

const sections = [['money+classify', testMoney], ['periods', testPeriods], ['model', testModel], ['budget', testBudget], ['insights', testInsights], ['access+report', testAccess], ['review fixes', testReview], ['export tables', testExportTables], ['xlsx', testXlsx], ['pdf', testPdf], ['requests', testRequests], ['share core', testShareCore], ['share service', testShareService], ['drive id', testDriveId], ['review fixes C', testReviewFixesC]];
module.exports = { load, mod, sections };
if (require.main === module) {
  (async () => {
    for (const [name, fn] of sections) { await fn(); console.log('ok', name); }
    console.log('expense-analytics: all passed');
  })().catch((e) => { console.error(e); process.exit(1); });
}
