/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test; everything is rolled back. */
// DR, purchase order and FTI PDF saves on PostgreSQL. The real Google module (with its test-site guard)
// runs against a fake googleapis, so nothing reaches Google; a Sheets read would fail the test.
//   node --env-file=.env.local scripts/test-pdf-saves-postgres.cjs
const assert = require('node:assert/strict');
const { createHarness, googleMocks, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) { console.log('SKIP pdf-saves-postgres: no STAGING_APP_DATABASE_URL'); process.exit(0); }
for (const name of ['GOOGLE_PRIVATE_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN']) process.env[name] = 'test';
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;
process.env.STAGING_DRIVE_FOLDER_ID = 'test-folder';

const uploads = [];
let driveDown = false;
const files = {
  create: async ({ requestBody }) => {
    if (driveDown) throw new Error('Drive temporarily unavailable');
    uploads.push(requestBody);
    return { data: { id: `new-file-${uploads.length}` } };
  },
  update: async () => assert.fail('the test site must never replace a Drive file'),
  delete: async () => assert.fail('the test site must never delete a Drive file'),
  list: async () => ({ data: { files: [{ id: 'live-file' }] } }),
  get: async () => ({ data: new ArrayBuffer(0) }),
};
const cookieJar = new Map();
class NextResponse { static json(body, init = {}) { return new Response(JSON.stringify(body), { status: init.status ?? 200 }); } }
// Filled below with the real module, so the routes get its guard.
const google = {};
const h = createHarness({
  'next/headers': { cookies: async () => ({ get: (n) => (cookieJar.has(n) ? { value: cookieJar.get(n) } : undefined), set: () => {}, delete: () => {} }) },
  'next/server': { NextResponse },
  '@/lib/googleSheets': google,
  ...googleMocks({ auth: { OAuth2: class { setCredentials() {} }, JWT: class {} }, drive: () => ({ files: { ...files } }), sheets: () => ({ spreadsheets: { values: { append: async () => {} } } }) }),
});
Object.assign(google, h.load('src/lib/googleSheets.ts'));
const db = h.load('src/lib/db/postgres.ts');
const q = (sql, params) => db.txQuery(sql, params);
const rollback = new Error('rollback');
const inRolledBack = (work) => async () => {
  uploads.length = 0;
  driveDown = false;
  await assert.rejects(db.inTransaction('test:pdf-saves', async () => { await signIn(); await work(); throw rollback; }), (error) => {
    if (error !== rollback) throw error;
    return true;
  });
};
async function signIn() {
  const [admin] = await q('select user_id, username, full_name from aic.users where user_role_id = 1 order by source_row limit 1');
  cookieJar.set('aic_session', h.load('src/lib/auth/session.ts').createSessionToken({ userId: admin.user_id, username: admin.username, email: '', userRoleId: 1, departmentId: 0, positionId: 0, fullName: admin.full_name }));
}
const PDF = Buffer.from('%PDF-1.4 test').toString('base64');
const savePdf = async (route, body) => {
  const res = await h.load(`src/app/api/${route}/save-pdf/route.ts`).POST(new Request('http://t/save-pdf', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, json: await res.json() };
};
const link = (n) => `https://drive.google.com/file/d/new-file-${n}/view`;

run('pdf-saves-postgres', [
  ['a DR PDF is uploaded, linked and its pending job cleared; saving again files a new copy', inRolledBack(async () => {
    const [dr] = await q('select dr_number from aic.delivery_receipts where drive_file_link is not null order by dr_number desc limit 1');
    await h.load('src/lib/db/outbox.ts').enqueueSideEffect('dr.pdf', String(dr.dr_number), {});
    const body = { drNumber: dr.dr_number, companyName: 'ACME Corp', deliveryDate: '2026-12-10', pdfBase64: PDF };
    const first = await savePdf('deliveries', body);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.deepEqual([first.json.fileLink, first.json.fileName], [link(1), `DR-12-2026-${dr.dr_number}_ACME_Corp.pdf`]);
    assert.deepEqual(uploads[0].parents, ['test-folder']);
    const stored = async () => (await q('select drive_file_link from aic.delivery_receipts where dr_number = $1', [dr.dr_number]))[0].drive_file_link;
    assert.equal(await stored(), link(1));
    assert.equal((await q("select count(*)::int n from aic.outbox where kind = 'dr.pdf' and document_key = $1 and status = 'pending'", [String(dr.dr_number)]))[0].n, 0);
    assert.equal((await savePdf('deliveries', body)).status, 200);
    assert.equal(await stored(), link(2));
  })],
  ['a DR save refuses a non-PDF and an unknown DR, uploading nothing', inRolledBack(async () => {
    assert.equal((await savePdf('deliveries', { drNumber: 1, companyName: 'X', pdfBase64: 'bm90IGEgcGRm' })).status, 400);
    assert.equal((await savePdf('deliveries', { drNumber: 999999999, companyName: 'X', pdfBase64: PDF })).status, 404);
    assert.equal(uploads.length, 0);
  })],
  ['a purchase order PDF is uploaded and linked', inRolledBack(async () => {
    const [po] = await q('select po_number from aic.purchase_orders order by po_number desc limit 1');
    const saved = await savePdf('purchase-orders', { poNumber: po.po_number, supplierName: 'X', pdfBase64: PDF });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.deepEqual([saved.json.fileLink, saved.json.fileName], [link(1), `${po.po_number.toUpperCase()}.pdf`]);
    assert.deepEqual(uploads[0].parents, ['test-folder']);
    assert.equal((await q('select drive_file_link from aic.purchase_orders where po_number = $1', [po.po_number]))[0].drive_file_link, link(1));
    assert.equal((await savePdf('purchase-orders', { poNumber: 'NO-SUCH-PO', supplierName: 'X', pdfBase64: PDF })).status, 404);
    assert.equal(uploads.length, 1);
  })],
  ['a queued FTI PDF is generated, uploaded and linked; a failure is recorded and retried later', inRolledBack(async () => {
    await q("update aic.fti_requests set pdf_status = null where pdf_status in ('PENDING', 'FAILED')");
    const [fti] = await q("select control_no from aic.fti_requests where upper(status) <> 'APPROVED' order by control_no desc limit 1");
    const jobs = h.load('src/lib/ftiPdfJobs.ts');
    const state = async () => (await q('select fti_file_link, pdf_status, pdf_attempts, pdf_retry_at > now() as later from aic.fti_requests where control_no = $1', [fti.control_no]))[0];
    await jobs.queueFTIPdf(fti.control_no);
    driveDown = true;
    assert.equal((await jobs.processFTIPdfJobs(1)).failedThisRun, 1);
    const failed = await state();
    assert.deepEqual([failed.pdf_status, Number(failed.pdf_attempts), failed.later], ['FAILED', 1, true]);
    driveDown = false;
    await jobs.processFTIPdfJobs(1);
    assert.equal(uploads.length, 0, 'the retry delay must be respected');
    await jobs.queueFTIPdf(fti.control_no);
    const done = await jobs.processFTIPdfJobs(1);
    assert.deepEqual([done.completed, done.pending], [1, 0]);
    const stored = await state();
    assert.deepEqual([stored.fti_file_link, stored.pdf_status || '', Number(stored.pdf_attempts)], [link(1), '', 0]);
    assert.deepEqual([uploads[0].name, uploads[0].parents], [`FTI_${fti.control_no}.pdf`, ['test-folder']]);
  })],
]).finally(closePool);
