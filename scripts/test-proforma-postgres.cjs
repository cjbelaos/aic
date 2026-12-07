/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database. */
// Proforma invoices on PostgreSQL (invoices plan, Task 8). Every case runs in a rolled-back transaction.
// Google is refused by the harness, so a passing issue also proves no tracker is written.
//   node --env-file=C:/Users/chris/aic/.env.local scripts/test-proforma-postgres.cjs
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) { console.log('SKIP proforma-postgres: no STAGING_APP_DATABASE_URL'); process.exit(0); }
const cookieJar = new Map();
const drive = { created: [], touched: [], used: false };
const fakeDrive = {
  files: {
    create: async (args) => { drive.created.push(args.requestBody); return { data: { id: `FILE-${drive.created.length}` } }; },
    update: async () => { drive.touched.push('update'); return { data: {} }; },
    list: async () => { drive.touched.push('list'); return { data: { files: [] } }; },
  },
};
const refuse = () => { throw new Error('Test tried to use Google (getSheetsClient); tests must stay off live Sheets/Drive.'); };
const h = createHarness({
  'next/headers': { cookies: async () => ({ get: (n) => (cookieJar.has(n) ? { value: cookieJar.get(n) } : undefined), set: () => {}, delete: () => {} }) },
  'next/server': { NextResponse: class { static json(body, init = {}) { return new Response(JSON.stringify(body), { status: init.status ?? 200, headers: { 'content-type': 'application/json' } }); } } },
  '@/lib/googleSheets': { getSheetsClient: refuse, getDatabaseSpreadsheetId: refuse, escapeDriveQueryValue: (v) => v, getDriveUploadClient: async () => { drive.used = true; return fakeDrive; } },
});
const db = h.load('src/lib/db/postgres.ts');
const service = h.load('src/lib/proforma/service.ts');
const repository = h.load('src/lib/proforma/repository.ts');
const { ProformaError, defaultProformaItems } = h.load('src/lib/proforma/domain.ts');
const salesOrderRepository = h.load('src/lib/salesOrders/repository.ts');
const ACTOR = 'test:proforma';
const ROLLBACK = new Error('rollback');
const inRolledBack = (fn) => async () => {
  try { await db.inTransaction(ACTOR, async () => { await fn(); throw ROLLBACK; }); }
  catch (e) { if (e !== ROLLBACK) throw e; return; }
  throw new Error('transaction was not rolled back');
};
const q = (sql, params) => db.txQuery(sql, params);
const stored = async (id) => (await q('select *, invoice_date::text as date_text from aic.proforma_invoices where id = $1', [id]))[0];
const rejects = async (promise, pattern, status) => {
  try { await promise; } catch (error) {
    assert.ok(error instanceof ProformaError, `expected a ProformaError, got ${error?.message}`);
    assert.match(error.message, pattern);
    if (status) assert.equal(error.status, status);
    return;
  }
  assert.fail('expected the call to be refused');
};

let fx;
const user = () => ({ userId: fx.userId, fullName: 'Proforma Tester' });
const input = (overrides = {}) => ({
  id: `test-pfi-${randomUUID()}`, expectedVersion: 0, salesOrderId: fx.order.sales_order_id, date: '2026-12-07',
  drNo: '', notes: '', remarks: '', items: fx.items, ...overrides,
});

async function loadFixture() {
  const [admin] = await db.dbQuery("select user_id from aic.users where coalesce(full_name, '') <> '' order by source_row limit 1");
  const [order] = await db.dbQuery(`select so.sales_order_id, so.grand_total::float8 as total from aic.sales_orders so
    where so.order_status = 'CONFIRMED' and so.grand_total between 1000 and 100000
      and not exists (select 1 from aic.proforma_invoices p where p.sales_order_id = so.sales_order_id)
    order by so.source_row desc limit 1`);
  assert.ok(order, 'no confirmed Sales Order to test with');
  const items = defaultProformaItems(await salesOrderRepository.readSalesOrderItems(order.sales_order_id));
  assert.ok(items.length, 'the Sales Order has no billable lines');
  fx = { userId: admin.user_id, order, items };
}

const uploadFile = (id, version, kind = 'pdf') => {
  const form = new FormData();
  form.set('file', new File([Buffer.from('%PDF-1.4 test')], 'x.pdf', { type: 'application/pdf' }));
  form.set('kind', kind); form.set('version', String(version));
  return h.load('src/app/api/proforma-invoices/[id]/files/route.ts').POST(new Request('http://t/', { method: 'POST', body: form }), { params: Promise.resolve({ id }) });
};
const withFolderVar = async (value, fn) => {
  const previous = process.env.PROFORMA_DRIVE_FOLDER_ID;
  if (value === undefined) delete process.env.PROFORMA_DRIVE_FOLDER_ID; else process.env.PROFORMA_DRIVE_FOLDER_ID = value;
  try { return await fn(); } finally { if (previous === undefined) delete process.env.PROFORMA_DRIVE_FOLDER_ID; else process.env.PROFORMA_DRIVE_FOLDER_ID = previous; }
};

run('proforma-postgres', [
  ['setup', loadFixture],
  ['reads imported proformas with their items', async () => {
    const all = await repository.readProformas();
    assert.ok(all.length >= 13, `expected the imported proformas, got ${all.length}`);
    const sample = all.find((invoice) => invoice.sourceRow > 0 && invoice.items.length);
    assert.ok(sample, 'no imported proforma with items');
    assert.equal(typeof sample.totalAmount, 'number');
    assert.equal(typeof sample.version, 'number');
    assert.match(sample.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Array.isArray(sample.items) && typeof sample.items[0].productName === 'string');
    assert.equal(all.filter((invoice) => invoice.status === 'ISSUED').every((invoice) => /^AIC-PFI-\d{3}-\d{3}$/.test(invoice.invoiceNo)), true);
  }],
  ['draft saves', inRolledBack(async () => {
    const draft = input({ notes: ' first ' });
    const saved = await service.saveProforma(draft, user(), false);
    assert.deepEqual([saved.status, saved.invoiceNo, saved.version, saved.notes], ['DRAFT', '', 1, 'first']);
    const row = await stored(draft.id);
    assert.equal(row.status, 'DRAFT');
    assert.equal(row.version, 1);
    assert.equal(row.date_text, '2026-12-07');
    assert.equal(row.sales_order_id, fx.order.sales_order_id);
    assert.equal(JSON.parse(typeof row.items_json === 'string' ? row.items_json : JSON.stringify(row.items_json)).length, fx.items.length);
    const again = await service.saveProforma({ ...draft, expectedVersion: 1, notes: 'second' }, user(), false);
    assert.deepEqual([again.version, again.notes], [2, 'second']);
  })],
  ['issue assigns the next number after the highest existing, at least PFI-020', inRolledBack(async () => {
    const [{ mx }] = await q("select coalesce(max(substring(invoice_no from 9)::text), '') as mx from aic.proforma_invoices where invoice_no ~ '^AIC-PFI-[0-9]{3}-[0-9]{3}$'");
    const highest = Number(mx.replace('-', '') || 0);
    const draft = input();
    await service.saveProforma(draft, user(), false);
    const issued = await service.changeProforma(draft.id, 'issue', 1, user(), undefined, false);
    const expected = Math.max(19, highest) + 1;
    assert.equal(issued.invoiceNo, `AIC-PFI-${String(expected).padStart(6, '0').replace(/^(\d{3})(\d{3})$/, '$1-$2')}`);
    assert.equal(issued.sourceInvoiceNo, `PFI-${String(expected).padStart(3, '0')}`);
    assert.equal(issued.status, 'ISSUED');
    assert.equal((await stored(draft.id)).invoice_no, issued.invoiceNo);
  })],
  ['a stale version answers 409', inRolledBack(async () => {
    const draft = input();
    await service.saveProforma(draft, user(), false);
    await rejects(service.saveProforma({ ...draft, expectedVersion: 0 }, user(), false), /changed|not found/i, 409);
    await rejects(service.changeProforma(draft.id, 'issue', 7, user(), undefined, false), /changed/i, 409);
    assert.equal((await stored(draft.id)).version, 1, 'the stored draft must be untouched');
  })],
  ['issued total over the Sales Order is refused', inRolledBack(async () => {
    const draft = input({ items: fx.items.map((item, i) => (i === 0 ? { ...item, quantity: item.quantity * 1000 } : item)) });
    await service.saveProforma(draft, user(), false);
    await rejects(service.changeProforma(draft.id, 'issue', 1, user(), undefined, false), /exceed the Sales Order total/i);
    const row = await stored(draft.id);
    assert.deepEqual([row.status, row.invoice_no], ['DRAFT', null]);
    await rejects(service.saveProforma({ ...draft, expectedVersion: 1, issue: true }, user(), false), /exceed the Sales Order total/i);
  })],
  ['cancel', inRolledBack(async () => {
    const draft = input();
    await service.saveProforma(draft, user(), false);
    const issued = await service.changeProforma(draft.id, 'issue', 1, user(), undefined, false);
    const cancelled = await service.changeProforma(draft.id, 'cancel', issued.version, user(), undefined, false);
    assert.deepEqual([cancelled.status, cancelled.version], ['CANCELLED', issued.version + 1]);
    assert.equal((await stored(draft.id)).status, 'CANCELLED');
    await rejects(service.saveProforma({ ...draft, expectedVersion: cancelled.version }, user(), false), /Cancelled proformas cannot be edited/);
  })],
  ['issuing writes no tracker and keeps sourceRow', inRolledBack(async () => {
    const [imported] = await q("select id, legacy_source_row, version, invoice_no from aic.proforma_invoices where status = 'ISSUED' and legacy_source_row > 0 order by legacy_source_row limit 1");
    const changed = await service.changeProforma(imported.id, 'notes', imported.version, user(), 'a note', true);
    assert.equal(changed.notes, 'a note');
    assert.equal(changed.version, imported.version + 1);
    const row = await stored(imported.id);
    assert.equal(row.legacy_source_row, imported.legacy_source_row);
    assert.equal(row.invoice_no, imported.invoice_no);
    const draft = input();
    await service.saveProforma(draft, user(), false);
    assert.equal((await service.changeProforma(draft.id, 'issue', 1, user(), undefined, false)).sourceRow, 0);
  })],
  ['a failed write leaves no number consumed', inRolledBack(async () => {
    const tooBig = input({ items: fx.items.map((item, i) => (i === 0 ? { ...item, quantity: item.quantity * 1000 } : item)) });
    await service.saveProforma(tooBig, user(), false);
    await rejects(service.changeProforma(tooBig.id, 'issue', 1, user(), undefined, false), /exceed the Sales Order total/i);
    const fine = input();
    await service.saveProforma(fine, user(), false);
    const issued = await service.changeProforma(fine.id, 'issue', 1, user(), undefined, false);
    const [{ n }] = await q('select count(*)::int as n from aic.proforma_invoices where invoice_no = $1', [issued.invoiceNo]);
    assert.equal(n, 1);
    const [{ dup }] = await q('select count(*)::int as dup from (select invoice_no from aic.proforma_invoices where invoice_no is not null group by 1 having count(*) > 1) d');
    assert.equal(dup, 0, 'no number may be used twice');
  })],
  ['file upload without PROFORMA_DRIVE_FOLDER_ID answers 400 and uploads nothing', inRolledBack(async () => {
    cookieJar.set('aic_session', h.load('src/lib/auth/session.ts').createSessionToken({ userId: fx.userId, username: 'tester', email: '', userRoleId: 1, departmentId: 0, positionId: 0, fullName: 'Proforma Tester' }));
    const draft = input();
    await service.saveProforma(draft, user(), false);
    const issued = await service.changeProforma(draft.id, 'issue', 1, user(), undefined, false);
    drive.used = false; drive.created.length = 0; drive.touched.length = 0;
    const res = await withFolderVar(undefined, () => uploadFile(draft.id, issued.version));
    const json = await res.json();
    assert.equal(res.status, 400, JSON.stringify(json));
    assert.match(json.error, /PROFORMA_DRIVE_FOLDER_ID/);
    assert.equal(drive.used, false, 'Drive was touched');
    assert.equal(drive.created.length + drive.touched.length, 0);
  })],
  ['a second upload creates a new file and never calls files.update', inRolledBack(async () => {
    const draft = input();
    await service.saveProforma(draft, user(), false);
    const issued = await service.changeProforma(draft.id, 'issue', 1, user(), undefined, false);
    drive.created.length = 0; drive.touched.length = 0;
    const first = await withFolderVar('FOLDER-TEST', () => uploadFile(draft.id, issued.version));
    assert.equal(first.status, 200, JSON.stringify(await first.json()));
    const second = await withFolderVar('FOLDER-TEST', () => uploadFile(draft.id, issued.version));
    assert.equal(second.status, 200, JSON.stringify(await second.json()));
    assert.equal(drive.created.length, 2, 'each upload adds a file');
    assert.deepEqual(drive.touched, [], 'no list or update on staging');
    assert.deepEqual(drive.created.map((file) => file.parents?.[0]), ['FOLDER-TEST', 'FOLDER-TEST']);
    assert.match((await stored(draft.id)).pdf_link, /FILE-2/);
  })],
]).finally(closePool);
