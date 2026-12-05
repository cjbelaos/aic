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

async function task3() {
  const positionUtils = load('src/lib/positionUtils.ts');
  const rules = load('src/lib/liquidation-non-vat.ts', { '@/lib/positionUtils': positionUtils });
  const can = (positionTitle, extra = {}) => rules.canConfirmNonVat({ positionTitle, superAdmin: false, userId: 'me', ownerId: 'owner', ...extra });
  for (const title of ['Manager', ' manager ', 'General Manager', 'GM', 'CFO', 'COO', 'CEO', 'Chief Financial Officer']) assert.equal(can(title), true, title);
  for (const title of ['Supervisor', 'Staff', 'Technician', 'Tech Admin', '']) assert.equal(can(title), false, title);
  assert.equal(can('Manager', { ownerId: 'me' }), false);
  assert.equal(can('Technician', { ownerId: 'me', superAdmin: true }), true);

  const receipts = () => [stored(input, 'z').map((cell, i) => i === 1 ? 'else' : cell), Array(37).fill(''), stored(input, 'a')];
  const confirm = (fake, id = 'a') => loadLiquidationSheets(fake).confirmNonVatReceipt('liq', id, 'boss');
  const reads = [];
  const fake = fakeSheets({ liquidations: [liq('SUBMITTED', 'boss')], receipts: receipts(), onGet: (range) => reads.push(range) });
  const result = await confirm(fake);
  assert.equal(result.confirmedBy, 'boss');
  assert.ok(!Number.isNaN(Date.parse(result.confirmedAt)));
  assert.deepEqual(reads.filter((range) => range.startsWith('ReceiptItems')), ['ReceiptItems!A2:AK', 'ReceiptItems!A2:A']);
  assert.deepEqual(fake.calls.reads, ['Liquidations+ReceiptItems!A2:AK', 'ReceiptItems!A2:A'], 'two Sheets read requests per confirm');
  assert.equal(fake.calls.update.length, 1);
  assert.deepEqual(
    [fake.calls.update[0].range, fake.calls.update[0].valueInputOption, fake.calls.update[0].requestBody.values],
    ['ReceiptItems!AJ4:AK4', 'RAW', [['boss', result.confirmedAt]]]);
  assert.equal(fake.calls.append.length + fake.calls.batchUpdate.length + fake.calls.structural.length, 0);

  const nothing = async (fixture, run, error) => {
    await assert.rejects(run(fixture), error);
    assert.equal(fixture.calls.update.length + fixture.calls.batchUpdate.length, 0, String(error));
  };
  await nothing(sheetsWith([stored(vatInput)], 'SUBMITTED'), confirm, /has VAT/);
  await nothing(sheetsWith([stored({ ...input, nonVatReason: undefined })], 'SUBMITTED'), confirm, /cannot be confirmed.*Choose why/);
  await nothing(sheetsWith(receipts(), 'SUBMITTED'), (f) => confirm(f, 'z'), /not found/);
  await nothing(sheetsWith(receipts(), 'SAVED'), confirm, /submitted/i);
  await nothing(fakeSheets({ liquidations: [liq('SUBMITTED')], receipts: receipts(),
    onGet: (range, rows) => { if (range === 'ReceiptItems!A2:A') rows.shift(); } }), confirm, /changed/);

  const sendBack = (f, comment, id = 'a') => loadLiquidationSheets(f).sendBackNonVatReceipt('liq', id, comment, 'boss');
  const back = sheetsWith([stored({ ...input, nonVatReason: undefined })], 'SUBMITTED', 'boss');
  await sendBack(back, '  Ask for the OR ');
  const cells = Object.fromEntries(back.calls.update.map((call) => [call.range, call.requestBody.values[0][0]]));
  assert.equal(cells['Liquidations!E2'], 'REQUESTED_FOR_CHANGE');
  assert.equal(cells['Liquidations!J2'], 'Sent back: 2026-11-11 FUEL (\u20b1100.00) - Ask for the OR');
  await nothing(sheetsWith(receipts(), 'SUBMITTED'), (f) => sendBack(f, '   '), /comment/i);
  await nothing(sheetsWith(receipts(), 'SUBMITTED'), (f) => sendBack(f, 'x', 'z'), /not found/);
  await nothing(sheetsWith(receipts(), 'APPROVED'), (f) => sendBack(f, 'x'), /submitted/i);
  await nothing(sheetsWith([stored(vatInput)], 'SUBMITTED'), (f) => sendBack(f, 'x'), /has VAT/);

  const access = load('src/lib/liquidation-return-access.ts', {
    '@/lib/auth/session': { isAdminUser: () => false },
    '@/lib/auth/superAdmin': { isSuperAdmin: (s) => s.userId === 'root' },
    '@/lib/positionSheets': { getPositions: async () => { positionReads++; return [{ positionId: 1, positionTitle: 'Manager' }, { positionId: 2, positionTitle: 'Supervisor' }]; } },
    '@/lib/userApproverSheets': { getUserApprovers: async () => ['mgr', 'sup', 'owner', 'root'].map((id) => ({ approverUserId: id, requesterUserId: 'owner' })) },
    '@/lib/liquidation-returns': { getLiquidationReturnAmount: () => 0 },
    '@/lib/liquidation-reference-edit': { canEditReferences: () => false },
    '@/lib/liquidation-non-vat': rules,
  });
  let session;
  let failure;
  let positionReads = 0;
  const done = [];
  const route = load('src/app/api/liquidations/route.ts', {
    'next/server': require('next/server'),
    '@/lib/auth/session': { requireAuthenticatedSession: async () => session },
    '@/lib/liquidationSheets': {
      getLiquidationById: async () => ({ liquidationId: 'liq', userId: 'owner', status: 'SUBMITTED', approvedByUserId: 'assigned' }),
      confirmNonVatReceipt: async (...args) => { if (failure) throw failure; done.push(['confirm', ...args]); return { confirmedBy: args[2], confirmedAt: 'now' }; },
      sendBackNonVatReceipt: async (...args) => { done.push(['back', ...args]); },
    },
    '@/lib/liquidationReturnSheets': {},
    '@/lib/liquidation-return-access': access,
    '@/lib/liquidation-reference-edit': {},
    '@/lib/userSheets': {},
    '@/lib/userApproverSheets': {},
  });
  const { NextRequest } = require('next/server');
  const post = (body) => route.POST(new NextRequest('http://localhost/api/liquidations', { method: 'POST', body: JSON.stringify(body) }));
  const request = { liquidationId: 'liq', receiptItemId: 'a', comment: 'why' };
  for (const [userId, positionId, status] of [
    ['mgr', 1, 200], ['assigned', 1, 200], ['root', 2, 200], ['sup', 2, 403], ['stranger', 1, 403], ['owner', 1, 403],
  ]) {
    session = { userId, positionId, departmentId: 1 };
    for (const action of ['confirm-non-vat', 'send-back-non-vat']) {
      const before = done.length;
      assert.equal((await post({ action, ...request })).status, status, `${userId} ${action}`);
      assert.equal(done.length - before, status === 200 ? 1 : 0);
    }
  }
  assert.deepEqual(done.slice(0, 2), [['confirm', 'liq', 'a', 'mgr'], ['back', 'liq', 'a', 'why', 'mgr']]);
  session = { userId: 'mgr', positionId: 1, departmentId: 1 };
  assert.equal((await post({ action: 'confirm-non-vat', liquidationId: 'liq' })).status, 400);
  const before = positionReads;
  for (let i = 0; i < 25; i++) assert.equal((await post({ action: 'confirm-non-vat', ...request })).status, 200);
  assert.equal(positionReads, before, 'quick confirmations reuse the approver lookup');
  failure = new Error("Quota exceeded for quota metric 'Read requests'");
  const originalError = console.error; console.error = () => {};
  const busy = await post({ action: 'confirm-non-vat', ...request });
  console.error = originalError;
  assert.equal(busy.status, 429);
  assert.match((await busy.json()).error, /wait a minute/i);
  console.log('Non-VAT confirm and send-back checks passed.');
}

async function defaultSiDate() {
  const dated = (item) => validation.withReceiptReferenceDates(item).siDate;
  assert.equal(dated(input), input.date, 'no number at all: Date - SI defaults to the receipt date');
  for (const field of ['siNumber']) assert.equal(dated({ ...input, [field]: '1' }), input.date);
  for (const field of ['drNumber', 'crNumber', 'bsNumber', 'orNumber', 'refNo', 'checkNo', 'cvNo']) {
    assert.equal(dated({ ...input, [field]: '1' }), undefined, field);
  }
  const fake = sheetsWith([]);
  await loadLiquidationSheets(fake).addReceiptItems('liq', [input], 'owner');
  assert.equal(fake.calls.append[0].requestBody.values[0][8], input.date);
  // A confirmed row saved before the default existed has a blank SIDate and must stay confirmed.
  const old = stored(confirmed).map((cell, i) => i === 8 ? '' : cell);
  const resaved = sheetsWith([old]);
  await loadLiquidationSheets(resaved).replaceReceiptItems('liq', [{ ...input, nonVatConfirmedBy: undefined }], 'owner');
  assert.deepEqual(resaved.calls.append[0].requestBody.values[0].slice(35), ['boss', '2026-11-12T00:00:00Z']);
  console.log('Default SI date checks passed.');
}

(async () => { await task1(); await task2(); await task3(); await defaultSiDate(); })().catch((error) => { console.error(error); process.exit(1); });
