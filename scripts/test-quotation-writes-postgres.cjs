/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test; everything is rolled back. */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Staging database configuration required.');
const actor = 'test:quotations';
const marker = `ZZ-TEST-${randomUUID()}`;
const to = 'buyer@example.test';
// Google is refused by the harness, so any Sheets call fails the test. Drive PDFs and recipients are faked.
const harness = createHarness({
  'next/headers': { cookies: async () => ({ get: () => undefined }) },
  '@/lib/auth/session': { requireAuthenticatedSession: async () => ({ userId: 'u1', username: actor }) },
  '@/lib/quotationPdfStorage': { createQuotationPdf: async () => `https://drive.test/${marker}`, copyLegacyQuotationPdf: async () => '' },
  '@/lib/companyContactSheets': { getCompanyContacts: async () => [] },
  '@/lib/quotationRecipients': { quotationRecipients: () => ({ to, cc: [] }), sameQuotationRecipients: () => true },
});
const db = harness.load('src/lib/db/postgres.ts');
const quotations = harness.load('src/lib/quotationSheets.ts');
const history = harness.load('src/lib/quotationHistory.ts');
const sending = harness.load('src/lib/quotationSending.ts');
const lock = harness.load('src/lib/quotationLock.ts');
const revision = harness.load('src/lib/quotationRevision.ts');
const pdfRoute = harness.load('src/app/api/quotations/save-pdf/route.ts');

const rollback = new Error('rollback');
const inRolledBack = (work) => assert.rejects(db.inTransaction(actor, async () => { await work(); throw rollback; }), (error) => {
  if (error !== rollback) throw error;
  return true;
});

const line = (description, quantity = 1, unitPrice = 100) => ({ description, quantity, unit: 'pc', unitPrice, notes: `${description} note` });
const payload = (extra = {}) => ({
  quotationNo: '', customer: marker, customerId: '', description: marker, amount: 100, discount: 0, file: '', date: '2026-12-10',
  preparedBy: 'Ana', approvedBy: '', sentBy: '', status: 'SAVED', terms: '30 days', delivery: '7 days', warranty: '1 year',
  items: [line('Filter')], notation: [{ notation: 'First note' }], ...extra,
});
const send = (q, deliver, sendId = randomUUID()) => sending.sendQuotationVersion(
  { quotationNo: q.quotationNo, sendId, snapshotToken: revision.quotationSnapshotToken(q), recipient: to, cc: [], actor, pdfBuffer: Buffer.from('%PDF-1.4 test') }, deliver);
const accept = async () => ({ messageId: 'm1', accepted: [to] });

run('quotation-writes-postgres', [
  ['create returns exactly what a reload returns', () => inRolledBack(async () => {
    const created = await quotations.addQuotation(payload(), actor);
    assert.match(created.quotationNo, /^Q-\d{8}-\d{3}$/);
    assert.deepEqual(created, await quotations.getQuotationByRefNo(created.quotationNo));
    assert.deepEqual(created.items.map((i) => [i.description, i.quantity, i.unitPrice, i.notes]), [['Filter', 1, 100, 'Filter note']]);
    assert.deepEqual(created.notation.map((n) => n.notation), ['First note']);
    assert.equal(created.createdBy, actor);
    await assert.rejects(quotations.addQuotation(payload({ quotationNo: created.quotationNo }), actor), /already exists/);
  })],
  ['every header field lands in its own column', () => inRolledBack(async () => {
    // Writes map values by position, so the two header lists must stay identical.
    assert.deepEqual(harness.load('src/lib/db/sheetColumns.generated.ts').SHEET_COLUMNS.Quotations.headers, harness.load('src/lib/quotationRow.ts').QUOTATION_ROW_HEADERS);
    const [company] = await db.dbQuery('select company_id from aic.companies limit 1');
    const fields = {
      customer: marker, customerId: company.company_id, description: marker, date: '2026-12-10', preparedBy: 'Ana', approvedBy: 'Ben',
      pricingMode: 'SINGLE_TOTAL', singleTotalPrice: 900, shippingFee: 25, paymentTermId: 'PT-TEST',
      terms: '45 days', delivery: '9 days', warranty: '2 years', recommendedByUserId: 'USER-TEST', recommendedByName: 'Cy',
    };
    const created = await quotations.addQuotation(payload(fields), actor);
    const stored = await quotations.getQuotationByRefNo(created.quotationNo);
    assert.deepEqual(Object.fromEntries(Object.keys(fields).map((key) => [key, stored[key]])), fields);
  })],
  ['the save screen path stores header, lines and notes', () => inRolledBack(async () => {
    const saved = await quotations.saveQuotationData({
      clientName: marker, quotationDescription: marker, grandTotal: 250, discount: 0, quotationNo: '', preparedByName: 'Ana', status: 'SAVED',
      items: [{ description: 'A', qty: 2, unit: 'pc', priceUnit: 100 }, { description: 'B', qty: 1, unit: 'pc', priceUnit: 50 }],
      notations: ['Note'], terms: '30 days', delivery: '7 days', warranty: '1 year', dateIssued: '2026-12-10',
    }, actor);
    const stored = await quotations.getQuotationByRefNo(saved.refNumber);
    assert.deepEqual([stored.amount, stored.items.map((i) => i.description), stored.notation.length], [250, ['A', 'B'], 1]);
  })],
  ['editing a draft assigns its number and replaces its lines', () => inRolledBack(async () => {
    const draft = await quotations.addQuotation(payload({ status: 'DRAFT', items: [line('A'), line('B')] }), actor);
    assert.match(draft.quotationNo, /^DRAFT-/);
    const saved = await quotations.updateQuotation(draft.quotationNo, payload({ quotationNo: draft.quotationNo, updatedAt: draft.updatedAt, items: [line('C', 3), line('D'), line('E')], notation: [] }), actor);
    assert.match(saved.quotationNo, /^Q-/);
    assert.equal(await quotations.getQuotationByRefNo(draft.quotationNo), null);
    assert.deepEqual(saved.items.map((i) => i.description), ['C', 'D', 'E']);
    assert.equal(saved.notation.length, 0);
    const trimmed = await quotations.updateQuotation(saved.quotationNo, { ...saved, items: [line('C', 4)] }, actor);
    assert.deepEqual(trimmed.items.map((i) => [i.description, i.quantity]), [['C', 4]]);
    await assert.rejects(quotations.updateQuotation(saved.quotationNo, { ...trimmed, updatedAt: '2000-01-01T00:00:00.000Z' }, actor), /changed/);
  })],
  ['status change and delete', () => inRolledBack(async () => {
    const created = await quotations.addQuotation(payload({ status: 'DRAFT', quotationNo: marker }), actor);
    await quotations.updateQuotationStatus(created.quotationNo, 'SAVED', actor);
    assert.equal((await quotations.getQuotationByRefNo(created.quotationNo)).status, 'SAVED');
    await quotations.deleteQuotationByRefNo(created.quotationNo, actor);
    assert.equal(await quotations.getQuotationByRefNo(created.quotationNo), null);
    const [{ n }] = await db.txQuery('select count(*)::int as n from aic.quotation_details where quotation_no = $1', [created.quotationNo]);
    assert.equal(n, 0);
  })],
  ['saving a PDF links it without changing the edit stamp', () => inRolledBack(async () => {
    // An imported quotation: its stamp is older than this transaction, so any bump would show.
    const before = (await quotations.getQuotations()).find((q) => q.terms && q.delivery && q.warranty && q.updatedAt && q.status === 'SAVED');
    assert.ok(before, 'staging needs one imported SAVED quotation with terms');
    const response = await pdfRoute.POST(new Request('http://test/api', { method: 'POST', body: JSON.stringify({ quotationNo: before.quotationNo, pdfBase64: Buffer.from('%PDF-1.4 test').toString('base64'), snapshotToken: revision.quotationSnapshotToken(before) }) }));
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    const after = await quotations.getQuotationByRefNo(before.quotationNo);
    assert.equal(after.file, `https://drive.test/${marker}`);
    assert.equal(revision.quotationSnapshotToken(after), revision.quotationSnapshotToken(before));
  })],
  ['sending records history, marks SENT, and the next edit becomes a revision', () => inRolledBack(async () => {
    const q = await quotations.addQuotation(payload(), actor);
    const result = await send(q, async (...args) => {
      assert.equal((await history.getQuotationHistory(q.quotationNo))[0].state, 'SENDING');
      return accept(...args);
    });
    assert.equal(result.revision, 0);
    const sent = await quotations.getQuotationByRefNo(q.quotationNo);
    assert.deepEqual([sent.status, sent.sentBy, sent.revisionPending], ['SENT', actor, false]);
    assert.ok(sent.lastSentAt && sent.file);
    assert.deepEqual((await history.getQuotationHistory(q.quotationNo)).map((e) => [e.state, e.messageId]), [['SENT', 'm1']]);
    const revised = await quotations.updateQuotation(q.quotationNo, { ...sent, status: 'SAVED' }, actor);
    assert.deepEqual([revised.status, revised.revisionPending], ['SAVED', true]);
    await assert.rejects(quotations.deleteQuotationByRefNo(q.quotationNo, actor), /cannot be deleted/);
  })],
  ['a rejected email is FAILED and retryable; an unclear one blocks resending', () => inRolledBack(async () => {
    const q = await quotations.addQuotation(payload(), actor);
    await assert.rejects(send(q, async () => { throw Object.assign(new Error('rejected'), { responseCode: 550 }); }), /rejected/);
    await assert.rejects(send(q, async () => { throw new Error('socket closed'); }), /uncertain/);
    assert.deepEqual((await history.getQuotationHistory(q.quotationNo)).map((e) => e.state).sort(), ['FAILED', 'UNCERTAIN']);
    await assert.rejects(send(q, accept), /in progress or uncertain/);
  })],
  ['only one quotation operation runs at a time, and the lock does not wrap its writes', async () => {
    await lock.withQuotationLock('a', async () => {
      assert.equal(db.currentActor(), undefined);
      await assert.rejects(lock.withQuotationLock('b', async () => {}), /Another operation/);
    });
    await lock.withQuotationLock('c', async () => {});
  }],
  ['nothing persisted', async () => {
    const [{ n }] = await db.dbQuery('select count(*)::int as n from aic.quotations where description = $1', [marker]);
    assert.equal(n, 0);
  }],
]).finally(closePool);
