/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database. */
// Service and Sales Invoice routes on PostgreSQL (invoices plan, Task 7). Each case runs inside an outer
// transaction that is rolled back; the route's own transaction nests in it as a savepoint. Google is
// refused except a fake Drive for the scan upload.
//   node --env-file=C:/Users/chris/aic/.env.local scripts/test-invoice-routes-postgres.cjs
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) { console.log('SKIP invoice-routes-postgres: no STAGING_APP_DATABASE_URL'); process.exit(0); }
const cookieJar = new Map();
class NextResponse { static json(body, init = {}) { return new Response(JSON.stringify(body), { status: init.status ?? 200, headers: { 'content-type': 'application/json' } }); } }
const drive = { created: [], touched: false };
const fakeDrive = {
  files: {
    create: async (args) => { drive.created.push(args.requestBody); return { data: { id: 'FILE-TEST-1' } }; },
    get: async () => { drive.touched = true; return { data: {} }; },
    update: async () => { drive.touched = true; },
  },
  permissions: { create: async () => ({}) },
};
const h = createHarness({
  'next/headers': { cookies: async () => ({ get: (n) => (cookieJar.has(n) ? { value: cookieJar.get(n) } : undefined), set: () => {}, delete: () => {} }) },
  'next/server': { NextResponse, after: () => {} },
  '@/lib/googleSheets': { getDriveUploadClient: async () => { drive.used = true; return fakeDrive; } },
});
const db = h.load('src/lib/db/postgres.ts');
const { createInvoiceRepository } = h.load('src/lib/invoiceRepository.ts');
const repos = { service: createInvoiceRepository('service'), sales: createInvoiceRepository('sales') };
const tables = { service: 'aic.service_invoices', sales: 'aic.sales_invoices' };
const folderVar = { service: 'SERVICE_INVOICE_SCAN_DRIVE_FOLDER_ID', sales: 'SALES_INVOICE_SCAN_DRIVE_FOLDER_ID' };
const ACTOR = 'test:invoice-routes';
const ROLLBACK = new Error('rollback');
const inRolledBack = (fn) => async () => {
  try { await db.inTransaction(ACTOR, async () => { await fn(); throw ROLLBACK; }); }
  catch (e) { if (e !== ROLLBACK) throw e; return; }
  throw new Error('transaction was not rolled back');
};
const q = (sql, params) => db.txQuery(sql, params);

let f;
const payload = (kind, invoiceNo, overrides = {}) => ({
  invoiceNo, date: '2026-12-01', customerId: f.customer, preparedBy: 'Integration Test', status: 'created', manualCategories: ['Parts'],
  items: [{ description: 'ROUTE LINE', quantity: 1, unitPrice: 100 }],
  ...(kind === 'service' ? { assignedTechnicianUserId: f.admin.user_id } : { assignedPicUserId: f.admin.user_id }),
  ...overrides,
});
const scanForm = (invoiceNo) => {
  const form = new FormData();
  form.set('invoiceNo', invoiceNo);
  form.set('file', new File([new Uint8Array([37, 80, 68, 70])], 'scan.pdf', { type: 'application/pdf' }));
  return form;
};
const upload = (kind, invoiceNo) => h.load(`src/app/api/${kind}-invoices/upload-scanned/route.ts`).POST(new Request(`http://t/api/${kind}-invoices/upload-scanned`, { method: 'POST', body: scanForm(invoiceNo) }));
const withFolderVar = async (kind, value, fn) => {
  const previous = process.env[folderVar[kind]];
  if (value === undefined) delete process.env[folderVar[kind]]; else process.env[folderVar[kind]] = value;
  try { return await fn(); } finally { if (previous === undefined) delete process.env[folderVar[kind]]; else process.env[folderVar[kind]] = previous; }
};

run('invoice-routes-postgres', [
  ['setup: session and customer', async () => {
    const [admin] = await db.dbQuery("select user_id, username, full_name from aic.users where user_role_id = 1 and coalesce(full_name,'') <> '' order by source_row limit 1");
    const [company] = await db.dbQuery("select company_id from aic.companies where company_type in ('Customer','Both') and lower(status) = 'active' order by source_row limit 1");
    cookieJar.set('aic_session', h.load('src/lib/auth/session.ts').createSessionToken({ userId: admin.user_id, username: admin.username, email: '', userRoleId: 1, departmentId: 0, positionId: 0, fullName: admin.full_name }));
    f = { admin, customer: company.company_id };
  }],
  ...['service', 'sales'].map((kind) => [`upload-scanned without the folder variable answers 400 and uploads nothing (${kind})`, inRolledBack(async () => {
    drive.used = false; drive.created.length = 0;
    const res = await withFolderVar(kind, undefined, () => upload(kind, 'NO-SUCH-INVOICE'));
    const json = await res.json();
    assert.equal(res.status, 400, JSON.stringify(json));
    assert.match(json.error, new RegExp(folderVar[kind]));
    assert.equal(drive.used, false, 'Drive was touched');
    assert.equal(drive.created.length, 0);
  })]),
  ...['service', 'sales'].map((kind) => [`upload-scanned reads the invoice from the database and uploads into the configured folder (${kind})`, inRolledBack(async () => {
    const no = `TEST-ROUTE-SCAN-${kind}`;
    await repos[kind].processServiceInvoice(payload(kind, no), ACTOR);
    drive.used = false; drive.created.length = 0;
    const res = await withFolderVar(kind, 'FOLDER-TEST', () => upload(kind, no));
    const json = await res.json();
    assert.equal(res.status, 200, JSON.stringify(json));
    assert.deepEqual(drive.created.map((c) => c.parents), [['FOLDER-TEST']]);
    assert.equal(json.fileId, 'FILE-TEST-1');
    const [row] = await q(`select drive_file_link, manual_completion_data from ${tables[kind]} where invoice_no = $1`, [no]);
    assert.equal(row.drive_file_link, 'https://drive.google.com/file/d/FILE-TEST-1/view');
    assert.equal(row.manual_completion_data.scannedFileLink, row.drive_file_link);
    const missing = await withFolderVar(kind, 'FOLDER-TEST', () => upload(kind, 'NO-SUCH-INVOICE'));
    assert.equal(missing.status, 404);
    assert.equal(drive.created.length, 1, 'nothing is uploaded for an unknown invoice');
  })]),
  ['test-duplicate-items refuses on PostgreSQL', inRolledBack(async () => {
    const res = await h.load('src/app/api/service-invoices/test-duplicate-items/route.ts').POST(new Request('http://t/api/service-invoices/test-duplicate-items', { method: 'POST', body: JSON.stringify({ invoiceNo: 'X' }) }));
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /not available/);
  })],
  ...['service', 'sales'].map((kind) => [`the same requestId creates one invoice (${kind})`, inRolledBack(async () => {
    const route = h.load(`src/app/api/${kind}-invoices/route.ts`);
    const requestId = randomUUID();
    const send = (body) => route.POST(new Request(`http://t/api/${kind}-invoices`, { method: 'POST', body: JSON.stringify(body) }));
    const body = { ...payload(kind, `TEST-ROUTE-IDEM-${kind}`), requestId };
    const first = await send(body);
    const firstJson = await first.json();
    assert.equal(first.status, 201, JSON.stringify(firstJson));
    const second = await send(body);
    assert.equal(second.status, 201);
    assert.equal((await second.json()).invoiceNo, firstJson.invoiceNo);
    assert.equal((await q(`select count(*)::int n from ${tables[kind]} where invoice_no = $1`, [body.invoiceNo]))[0].n, 1);
    // Same id, different content: refused, nothing changes.
    const clash = await send({ ...body, items: [{ description: 'OTHER', quantity: 2, unitPrice: 5 }] });
    assert.equal(clash.status, 409);
    // A new id with the same number is a real duplicate: refused with the "already exists" message.
    const dup = await send({ ...body, requestId: randomUUID() });
    assert.ok(dup.status >= 400, `duplicate answered ${dup.status}`);
    assert.match((await dup.json()).error, /already exists/);
    assert.equal((await q(`select count(*)::int n from ${tables[kind]} where invoice_no = $1`, [body.invoiceNo]))[0].n, 1);
  })]),
]).finally(closePool);
