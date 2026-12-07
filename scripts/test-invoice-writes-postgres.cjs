/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database. */
// Service and Sales Invoice writes on PostgreSQL (invoices plan, Tasks 3-7). Every case runs in a rolled-back transaction.
//   node --env-file=C:/Users/chris/aic/.env.local scripts/test-invoice-writes-postgres.cjs
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) { console.log('SKIP invoice-writes-postgres: no STAGING_APP_DATABASE_URL'); process.exit(0); }
const h = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) } });
const db = h.load('src/lib/db/postgres.ts');
const { createInvoiceRepository } = h.load('src/lib/invoiceRepository.ts');
const handoverCommit = h.load('src/lib/documentHandoverCommit.ts');
const handoverSheets = h.load('src/lib/documentHandoverSheets.ts');
const { allocateInvoiceDiscounts } = h.load('src/lib/serviceInvoiceDiscounts.ts');
const salesOrderService = h.load('src/lib/salesOrders/service.ts');
const { getOrderDetail } = salesOrderService;
const deliverySheets = h.load('src/lib/deliverySheets.ts');
const serviceInvoiceSheets = h.load('src/lib/serviceInvoiceSheets.ts');
const repos = { service: createInvoiceRepository('service'), sales: createInvoiceRepository('sales') };
const tables = { service: ['aic.service_invoices', 'aic.service_invoice_items'], sales: ['aic.sales_invoices', 'aic.sales_invoice_items'] };
const ACTOR = 'test:invoice-writes';
const ROLLBACK = new Error('rollback');
const inRolledBack = (fn) => async () => {
  try { await db.inTransaction(ACTOR, async () => { await fn(); throw ROLLBACK; }); }
  catch (e) { if (e !== ROLLBACK) throw e; return; }
  throw new Error('transaction was not rolled back');
};
const q = (sql, params) => db.txQuery(sql, params);
const header = async (kind, no) => (await q(`select *, invoice_date::text as date_text from ${tables[kind][0]} where invoice_no = $1`, [no]))[0];
const lines = (kind, no) => q(`select description, qty::text, unit_price::text, amount::text from ${tables[kind][1]} where invoice_no = $1 order by line_no`, [no]);

let fx;
const first = async (sql, params) => (await db.dbQuery(sql, params))[0];
async function loadFixture() {
  const customer = await first("select company_id from aic.companies where company_type in ('Customer', 'Both') and lower(status) = 'active' order by source_row limit 1");
  const user = await first("select user_id, full_name from aic.users where coalesce(full_name, '') <> '' order by source_row limit 1");
  const unbilled = `and not exists (select 1 from aic.service_invoices i where i.sales_order_id = so.sales_order_id)
                    and not exists (select 1 from aic.sales_invoices i where i.sales_order_id = so.sales_order_id)`;
  const order = (type, extra = '') => first(`select so.sales_order_id, so.customer_id, so.grand_total::float8 as total from aic.sales_orders so
    where so.order_status = 'CONFIRMED' and so.billing_type = $1 and so.grand_total between 1000 and 200000 ${unbilled} ${extra} order by so.source_row limit 1`, [type]);
  const discounted = await order('SERVICE_INVOICE', "and so.discount_total > 0 and so.discount_settings->>'mode' = 'OVERALL'");
  fx = {
    customer: customer.company_id, user,
    order: { service: await order('SERVICE_INVOICE'), sales: await order('SALES_INVOICE') },
    discounted: discounted ?? await order('SERVICE_INVOICE'), discountedHasDiscount: !!discounted,
    dr: await first(`select d.dr_number, d.company_id, d.sales_order_id, so.customer_po_no, so.sales_order_no as order_no, so.billing_type from aic.delivery_receipts d
      join aic.sales_orders so on so.sales_order_id = d.sales_order_id
      where so.order_status = 'CONFIRMED' and so.billing_type = 'SALES_INVOICE' and d.for_company_id is null and d.no_charge_reason is null and d.company_id = so.customer_id
        and so.grand_total between 1000 and 200000 ${unbilled} order by d.dr_number desc limit 1`),
  };
  assert.ok(fx.order.service && fx.order.sales, 'staging needs an unbilled confirmed order of each billing type');
}
const item = (description, unitPrice, quantity = 1) => ({ description, quantity, unitPrice });
const payload = (kind, invoiceNo, overrides = {}) => ({
  invoiceNo, date: '2026-12-01', customerId: fx.customer, preparedBy: 'Integration Test', status: 'created',
  manualCategories: ['Parts'], items: [item('TEST LINE A', 100, 2), item('TEST LINE B', 50.5)],
  ...(kind === 'service' ? { assignedTechnicianUserId: fx.user.user_id } : { assignedPicUserId: fx.user.user_id }),
  ...overrides,
});
const forOrder = (kind, overrides = {}) => ({ customerId: fx.order[kind].customer_id, salesOrderId: fx.order[kind].sales_order_id, manualCategories: kind === 'sales' ? ['Parts'] : [], ...overrides });
const create = (kind, body) => repos[kind].processServiceInvoice(body, ACTOR);
const handovers = (type, no) => q('select technician_id, status from aic.document_handovers where document_type = $1 and document_number = $2', [type, no]);
const patched = async (module, name, replacement, fn) => {
  const original = module[name];
  module[name] = replacement;
  try { return await fn(); } finally { module[name] = original; }
};


// An unbilled confirmed service order whose active service lines have no fulfillment yet.
async function completableOrder() {
  const candidates = await db.dbQuery(`select so.sales_order_id, so.customer_id, so.grand_total::float8 as total from aic.sales_orders so
    where so.order_status = 'CONFIRMED' and so.billing_type = 'SERVICE_INVOICE' and so.grand_total >= 100
      and exists (select 1 from aic.sales_order_items i where i.sales_order_id = so.sales_order_id and i.line_status = 'ACTIVE' and i.line_type = 'SERVICE')
      and not exists (select 1 from aic.service_invoices i where i.sales_order_id = so.sales_order_id)
      and not exists (select 1 from aic.sales_invoices i where i.sales_order_id = so.sales_order_id)
    order by so.source_row limit 25`);
  for (const candidate of candidates) {
    const detail = await getOrderDetail(candidate.sales_order_id);
    const service = detail.items.filter((i) => i.lineStatus === 'ACTIVE' && i.lineType === 'SERVICE');
    if (service.length && service.every((i) => !i.fulfilledQty) && candidate.total >= 100) return candidate;
  }
  throw new Error('staging needs an unbilled confirmed service order with unfulfilled service lines');
}
// Posted entries of one type (SERVICE_COMPLETION or REVERSAL) that came from this invoice.
const posted = async (orderId, invoiceNo, type = 'SERVICE_COMPLETION') => (await getOrderDetail(orderId)).fulfillments.filter((f) => f.status === 'POSTED' && f.fulfillmentType === type && f.sourceDocumentType === 'SERVICE_INVOICE' && f.sourceDocumentId === invoiceNo);

const forEachKind = (label, body) => ['service', 'sales'].map((kind) => [`${label} (${kind})`, inRolledBack(() => body(kind))]);

// ONLY=<text> runs the setup plus the cases whose name contains the text.
const only = (cases) => cases.filter(([label]) => !process.env.ONLY || label === 'setup: fixtures' || label.includes(process.env.ONLY));
run('invoice-writes-postgres', only([
  ['setup: fixtures', loadFixture],
  ...forEachKind('creates header and items', async (kind) => {
    const result = await create(kind, payload(kind, 'TEST-INV-1'));
    assert.equal(result.invoiceNo, 'TEST-INV-1');
    const row = await header(kind, 'TEST-INV-1');
    assert.deepEqual([row.customer_id, row.status, row.prepared_by, row.created_by], [fx.customer, 'created', 'Integration Test', ACTOR]);
    assert.equal(row.date_text, '2026-12-01');
    assert.deepEqual(await lines(kind, 'TEST-INV-1'), [
      { description: 'TEST LINE A', qty: '2', unit_price: '100', amount: '200' },
      { description: 'TEST LINE B', qty: '1', unit_price: '50.5', amount: '50.5' },
    ]);
  }),
  ...forEachKind('draft gets a DRAFT- number', async (kind) => {
    const result = await create(kind, payload(kind, '', { status: 'draft' }));
    assert.match(result.invoiceNo, /^DRAFT-\d+$/);
    assert.equal((await header(kind, result.invoiceNo)).status, 'draft');
    assert.equal((await lines(kind, result.invoiceNo)).length, 2);
  }),
  ...forEachKind('duplicate number is refused and the first invoice is unchanged', async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-2'));
    await assert.rejects(create(kind, payload(kind, 'TEST-INV-2', { preparedBy: 'Someone Else', items: [item('OTHER', 1)] })), /"TEST-INV-2" already exists/);
    assert.equal((await header(kind, 'TEST-INV-2')).prepared_by, 'Integration Test');
    assert.equal((await lines(kind, 'TEST-INV-2')).length, 2);
  }),
  ...forEachKind("a deleted invoice's number is still refused", async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-3'));
    await q(`update ${tables[kind][0]} set status = 'deleted' where invoice_no = 'TEST-INV-3'`);
    await assert.rejects(create(kind, payload(kind, 'TEST-INV-3')), /already exists/);
  }),
  ...forEachKind('an invoice exceeding the Sales Order total is refused, including after a first invoice in the same order', async (kind) => {
    const total = fx.order[kind].total;
    await assert.rejects(create(kind, payload(kind, 'TEST-INV-4', forOrder(kind, { items: [item('TOO BIG', total * 2)] }))), /exceeds the uninvoiced balance of AIC-SO-/);
    assert.equal(await header(kind, 'TEST-INV-4'), undefined);
    await create(kind, payload(kind, 'TEST-INV-5', forOrder(kind, { items: [item('FIRST', total * 0.4)] })));
    await assert.rejects(create(kind, payload(kind, 'TEST-INV-6', forOrder(kind, { items: [item('SECOND', total * 0.7)] }))), /exceeds the uninvoiced balance of AIC-SO-/);
    assert.equal(await header(kind, 'TEST-INV-6'), undefined);
    assert.equal((await header(kind, 'TEST-INV-5')).status, 'created');
  }),
  ['final service invoice creates its handover', inRolledBack(async () => {
    const result = await create('service', payload('service', 'TEST-INV-7'));
    assert.equal(result.trackerAssignmentOutcome, 'created');
    assert.deepEqual(await handovers('service_invoice', 'TEST-INV-7'), [{ technician_id: fx.user.user_id, status: 'handed_over' }]);
  })],
  ['a final service invoice without a technician is refused and saves nothing', inRolledBack(async () => {
    await assert.rejects(create('service', payload('service', 'TEST-INV-7B', { assignedTechnicianUserId: '' })), /Service Technician is required/);
    assert.equal(await header('service', 'TEST-INV-7B'), undefined);
  })],
  ['final sales invoice with a PIC creates one', inRolledBack(async () => {
    const result = await create('sales', payload('sales', 'TEST-INV-8'));
    assert.equal(result.trackerAssignmentOutcome, 'created');
    assert.deepEqual(await handovers('sales_invoice', 'TEST-INV-8'), [{ technician_id: fx.user.user_id, status: 'handed_over' }]);
  })],
  ['a sales draft makes no handover', inRolledBack(async () => {
    const result = await create('sales', payload('sales', '', { status: 'draft' }));
    assert.deepEqual(await handovers('sales_invoice', result.invoiceNo), []);
  })],
  ['a failing sales handover leaves the invoice saved with trackerAssignmentWarning', inRolledBack(async () => {
    const result = await patched(handoverSheets, 'ensureAutomaticDocumentHandover', async () => { await q('insert into aic.document_handovers (id) values (null)'); }, () => create('sales', payload('sales', 'TEST-INV-9')));
    assert.match(result.trackerAssignmentWarning, /Document Tracker assignment failed/);
    assert.equal((await header('sales', 'TEST-INV-9')).status, 'created');
    assert.equal((await lines('sales', 'TEST-INV-9')).length, 2);
  })],
  ['an outdated PO/TR on the linked DR is corrected', inRolledBack(async () => {
    if (!fx.dr) return console.log('     (skipped: no confirmed SALES_INVOICE order with a plain DR on staging)');
    await q("update aic.delivery_receipts set po_number = 'STALE-PO', sales_order_no = 'STALE-TR' where dr_number = $1", [fx.dr.dr_number]);
    const result = await create('sales', payload('sales', 'TEST-INV-10', { status: 'draft', customerId: fx.dr.company_id, drNumber: fx.dr.dr_number, manualCategories: ['Parts'], items: [item('FROM DR', 10)] }));
    const [dr] = await q('select po_number, sales_order_no from aic.delivery_receipts where dr_number = $1', [fx.dr.dr_number]);
    assert.deepEqual([dr.po_number, dr.sales_order_no], [fx.dr.customer_po_no || null, fx.dr.order_no]);
    const row = await header('sales', result.invoiceNo);
    assert.deepEqual([row.po_number, row.tr_number, row.sales_order_id], [fx.dr.customer_po_no || null, fx.dr.order_no, fx.dr.sales_order_id]);
  })],
  ['editing an invoice corrects an outdated PO/TR on its linked DR', inRolledBack(async () => {
    if (!fx.dr) return console.log('     (skipped: no confirmed SALES_INVOICE order with a plain DR on staging)');
    const made = await create('sales', payload('sales', '', { status: 'draft', customerId: fx.dr.company_id, drNumber: fx.dr.dr_number, manualCategories: ['Parts'], items: [item('FROM DR', 10)] }));
    await q("update aic.delivery_receipts set po_number = 'STALE-PO', sales_order_no = 'STALE-TR' where dr_number = $1", [fx.dr.dr_number]);
    await repos.sales.updateServiceInvoice(made.invoiceNo, { preparedBy: 'Edited By', drNumber: fx.dr.dr_number }, ACTOR);
    const [dr] = await q('select po_number, sales_order_no from aic.delivery_receipts where dr_number = $1', [fx.dr.dr_number]);
    assert.deepEqual([dr.po_number, dr.sales_order_no], [fx.dr.customer_po_no || null, fx.dr.order_no]);
  })],
  ['a duplicate invoice number is reported before the customer or order is checked', inRolledBack(async () => {
    await create('service', payload('service', 'TEST-INV-41'));
    await assert.rejects(create('service', payload('service', 'TEST-INV-41', { customerId: 'NO-SUCH-CUSTOMER' })), /"TEST-INV-41" already exists/);
  })],
  ['discounts are re-allocated across the order\'s draft and created invoices', inRolledBack(async () => {
    const order = fx.discounted;
    if (!fx.discountedHasDiscount) {
      // No staged order carries an overall discount: give this one a peso discount (rolled back with the case).
      await q(`update aic.sales_orders set discount_settings = '{"mode":"OVERALL","type":"PESO","value":100,"basis":"VAT_INCLUSIVE","scope":"FULL_LINE"}'::jsonb where sales_order_id = $1`, [order.sales_order_id]);
      await q("update aic.sales_order_items set discount_amount = 10 where sales_order_id = $1 and line_status = 'ACTIVE'", [order.sales_order_id]);
    }
    const body = (no, status, amount) => payload('service', no, { status, customerId: order.customer_id, salesOrderId: order.sales_order_id, manualCategories: [], items: [item('DISCOUNT LINE', amount)] });
    const one = await create('service', body('', 'draft', order.total * 0.2));
    // Make the first invoice's stored share stale: saving the second must rewrite it.
    await q("update aic.service_invoices set manual_completion_data = jsonb_set(manual_completion_data, '{discountData,discountAmount}', '0') where invoice_no = $1", [one.invoiceNo]);
    const two = await create('service', body('TEST-INV-11', 'created', order.total * 0.3));
    const stored = async (no) => Number((await header('service', no)).manual_completion_data.discountData.discountAmount);
    const detail = await getOrderDetail(order.sales_order_id);
    const expected = allocateInvoiceDiscounts(detail, [{ items: [item('DISCOUNT LINE', order.total * 0.2)], status: 'draft' }, { items: [item('DISCOUNT LINE', order.total * 0.3)], status: 'created' }], 'service');
    assert.equal(await stored(one.invoiceNo), expected[0].discountAmount);
    assert.equal(await stored('TEST-INV-11'), expected[1].discountAmount);
    assert.equal(two.discountAmount, expected[1].discountAmount);
    assert.ok(expected[0].discountAmount > 0 && expected[1].discountAmount > 0, 'the order has a discount to share');
  })],
  ['a failure after the header insert leaves nothing', inRolledBack(async () => {
    await patched(handoverCommit, 'commitDocumentWithHandover', async () => { throw new Error('handover exploded'); }, async () => {
      await assert.rejects(create('service', payload('service', 'TEST-INV-12')), /handover exploded/);
    });
    assert.equal(await header('service', 'TEST-INV-12'), undefined);
    assert.equal((await lines('service', 'TEST-INV-12')).length, 0);
  })],
  // ── Task 4: edit, promote a draft, delete ──
  ...forEachKind('imported invoice whose customer is not in the database can still be edited and corrected', async (kind) => {
    const [orphan] = await q(`select invoice_no from ${tables[kind][0]} where customer_id is null and coalesce(import_raw->>'CustomerId', '') <> '' and status in ('created') order by invoice_no limit 1`);
    if (!orphan) return;
    // The staged service invoice is a PMS invoice, whose billing rules refuse a bare edit; the full-row edit is checked on sales.
    if (kind === 'sales') {
      const edited = await repos[kind].updateServiceInvoice(orphan.invoice_no, { preparedBy: 'Edited By' }, ACTOR);
      assert.equal(edited.preparedBy, 'Edited By');
      assert.equal((await header(kind, orphan.invoice_no)).customer_id, null, 'the unresolved customer stays empty instead of breaking its foreign key');
    }
    // The corrected copy re-checks the customer, so it may be refused with a plain message (as on Sheets), but never with a database error.
    try { await repos[kind].cancelAndCreateCorrectedServiceInvoice(orphan.invoice_no, ACTOR, 'orphan reference test'); }
    catch (error) { assert.doesNotMatch(error.message, /foreign key|violates|invalid input/i); }
  }),
  ...forEachKind('edit replaces items', async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-20'));
    const result = await repos[kind].updateServiceInvoice('TEST-INV-20', { preparedBy: 'Edited By', items: [item('ONLY LINE', 75, 3)] }, ACTOR);
    assert.equal(result.invoiceNo, 'TEST-INV-20');
    assert.equal((await header(kind, 'TEST-INV-20')).prepared_by, 'Edited By');
    assert.deepEqual(await lines(kind, 'TEST-INV-20'), [{ description: 'ONLY LINE', qty: '3', unit_price: '75', amount: '225' }]);
  }),
  ...forEachKind('promoting a draft renames header and items to the paper number', async (kind) => {
    const draft = await create(kind, payload(kind, '', { status: 'draft' }));
    await repos[kind].updateServiceInvoice(draft.invoiceNo, { status: 'created', invoiceNo: 'TEST-INV-21', items: [item('PROMOTED', 10, 2)] }, ACTOR);
    assert.equal(await header(kind, draft.invoiceNo), undefined);
    assert.equal((await header(kind, 'TEST-INV-21')).status, 'created');
    assert.deepEqual(await lines(kind, 'TEST-INV-21'), [{ description: 'PROMOTED', qty: '2', unit_price: '10', amount: '20' }]);
    assert.equal((await lines(kind, draft.invoiceNo)).length, 0);
    const type = kind === 'service' ? 'service_invoice' : 'sales_invoice';
    assert.equal((await handovers(type, 'TEST-INV-21')).length, 1);
  }),
  ...forEachKind('promotion to a taken number is refused and the draft is unchanged', async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-22'));
    const draft = await create(kind, payload(kind, '', { status: 'draft' }));
    await assert.rejects(repos[kind].updateServiceInvoice(draft.invoiceNo, { status: 'created', invoiceNo: 'TEST-INV-22', items: [item('NOPE', 1)] }, ACTOR), /"TEST-INV-22" already exists/);
    assert.equal((await header(kind, draft.invoiceNo)).status, 'draft');
    assert.equal((await lines(kind, draft.invoiceNo)).length, 2);
    assert.equal((await lines(kind, 'TEST-INV-22')).length, 2);
  }),
  ...forEachKind('promotion without items keeps them under the new number', async (kind) => {
    const draft = await create(kind, payload(kind, '', { status: 'draft' }));
    await repos[kind].updateServiceInvoice(draft.invoiceNo, { status: 'created', invoiceNo: 'TEST-INV-23' }, ACTOR);
    assert.deepEqual((await lines(kind, 'TEST-INV-23')).map((l) => l.description), ['TEST LINE A', 'TEST LINE B']);
    assert.equal((await lines(kind, draft.invoiceNo)).length, 0);
  }),
  ...forEachKind("promoting a corrected copy updates the original's replacementInvoiceNo", async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-24'));
    const draft = await create(kind, payload(kind, '', { status: 'draft' }));
    await q(`update ${tables[kind][0]} set manual_completion_data = manual_completion_data || '{"replacesInvoiceNo":"TEST-INV-24"}'::jsonb where invoice_no = $1`, [draft.invoiceNo]);
    await repos[kind].updateServiceInvoice(draft.invoiceNo, { status: 'created', invoiceNo: 'TEST-INV-25' }, ACTOR);
    const original = await header(kind, 'TEST-INV-24');
    assert.equal(original.manual_completion_data.replacementInvoiceNo, 'TEST-INV-25');
    assert.equal(original.status, 'created');
  }),
  ...['cancelled', 'void', 'deleted'].map((status) => [`a ${status} invoice cannot be edited`, inRolledBack(async () => {
    await create('service', payload('service', 'TEST-INV-26'));
    await q(`update aic.service_invoices set status = '${status}' where invoice_no = 'TEST-INV-26'`);
    await assert.rejects(repos.service.updateServiceInvoice('TEST-INV-26', { preparedBy: 'X' }, ACTOR), /Invalid invoice status|reason is required|can no longer be edited/);
    assert.equal((await header('service', 'TEST-INV-26')).prepared_by, 'Integration Test');
  })]),
  ...forEachKind('delete sets status deleted', async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-27'));
    await repos[kind].deleteServiceInvoice('TEST-INV-27');
    assert.equal((await header(kind, 'TEST-INV-27')).status, 'deleted');
    assert.equal((await lines(kind, 'TEST-INV-27')).length, 2);
  }),
  ...forEachKind('a paid invoice cannot be deleted', async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-28'));
    await q(`update ${tables[kind][0]} set status = 'paid' where invoice_no = 'TEST-INV-28'`);
    await assert.rejects(repos[kind].deleteServiceInvoice('TEST-INV-28'), /paid|payment/i);
    assert.equal((await header(kind, 'TEST-INV-28')).status, 'paid');
  }),
  // ── Task 5: category, payment, corrected copy, manual completion ──
  ...forEachKind('category edit keeps all other metadata keys on a TR_NUMBER invoice', async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-30', { referenceMode: 'TR_NUMBER', poNo: 'PO-LEGACY', trNo: 'TR-LEGACY' }));
    await q(`update ${tables[kind][0]} set manual_completion_data = manual_completion_data || '{"legacyKey":"keep","scannedFileLink":"https://example.test/scan"}'::jsonb where invoice_no = 'TEST-INV-30'`);
    await repos[kind].updateServiceInvoiceCategory('TEST-INV-30', ['Consumables'], ACTOR);
    const row = await header(kind, 'TEST-INV-30');
    assert.deepEqual(row.manual_completion_data.manualCategories, ['Consumables']);
    assert.equal(row.manual_completion_data.legacyKey, 'keep');
    assert.equal(row.manual_completion_data.scannedFileLink, 'https://example.test/scan');
    assert.equal(row.manual_completion_data.billingMode, 'REGULAR');
    assert.deepEqual([row.reference_mode, row.po_number, row.tr_number, row.updated_by], ['TR_NUMBER', 'PO-LEGACY', 'TR-LEGACY', ACTOR]);
  }),
  ...forEachKind('payment label appends history', async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-31'));
    await repos[kind].updateServiceInvoicePayment('TEST-INV-31', 'partial', ACTOR);
    await repos[kind].updateServiceInvoicePayment('TEST-INV-31', 'partial', ACTOR); // unchanged: no second entry
    await repos[kind].updateServiceInvoicePayment('TEST-INV-31', 'full', ACTOR);
    const data = (await header(kind, 'TEST-INV-31')).manual_completion_data;
    assert.equal(data.paymentStatus, 'full');
    assert.deepEqual(data.paymentHistory.map((e) => [e.previousStatus, e.status, e.changedBy]), [['unpaid', 'partial', ACTOR], ['partial', 'full', ACTOR]]);
    assert.equal((await header(kind, 'TEST-INV-31')).status, 'created');
  }),
  ...forEachKind('corrected copy cancels the original and links both', async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-32'));
    const copyNo = await repos[kind].cancelAndCreateCorrectedServiceInvoice('TEST-INV-32', ACTOR, 'Wrong amount');
    const original = await header(kind, 'TEST-INV-32');
    const copy = await header(kind, copyNo);
    assert.equal(original.status, 'cancelled');
    assert.equal(original.manual_completion_data.replacementInvoiceNo, copyNo);
    assert.equal(original.manual_completion_data.statusReason, 'Wrong amount');
    assert.equal(copy.status, 'draft');
    assert.equal(copy.manual_completion_data.replacesInvoiceNo, 'TEST-INV-32');
    assert.equal((await lines(kind, copyNo)).length, 2);
  }),
  ...forEachKind('corrected copy repeated returns the same replacement', async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-33'));
    const first = await repos[kind].cancelAndCreateCorrectedServiceInvoice('TEST-INV-33', ACTOR, 'Typo');
    assert.equal(await repos[kind].cancelAndCreateCorrectedServiceInvoice('TEST-INV-33', ACTOR, 'Typo'), first);
    assert.equal((await q(`select count(*)::int n from ${tables[kind][0]} where manual_completion_data->>'replacesInvoiceNo' = 'TEST-INV-33'`))[0].n, 1);
  }),
  ...forEachKind('scan record stores link, user and time', async (kind) => {
    await create(kind, payload(kind, 'TEST-INV-34'));
    await repos[kind].recordServiceInvoiceScan('TEST-INV-34', 'https://example.test/scan.pdf', ACTOR);
    const row = await header(kind, 'TEST-INV-34');
    assert.equal(row.drive_file_link, 'https://example.test/scan.pdf');
    assert.deepEqual([row.manual_completion_data.scannedFileLink, row.manual_completion_data.scannedBy, row.updated_by], ['https://example.test/scan.pdf', ACTOR, ACTOR]);
    assert.ok(Date.parse(row.manual_completion_data.scannedAt) > Date.now() - 60000);
  }),
  ['manual completion takes the Sales Order lock before the invoice lock (same order as a Sales Order edit)', inRolledBack(async () => {
    const order = await completableOrder();
    const no = 'TEST-INV-35B';
    await create('service', payload('service', no, { customerId: order.customer_id, salesOrderId: order.sales_order_id, manualCategories: [], items: [item('SERVICE DONE', 1)] }));
    const actor = { userId: ACTOR, displayName: 'Test Actor' };
    const original = db.txQuery;
    const locks = [];
    db.txQuery = (sql, params) => { const m = /hashtext\('([^']+)'\)/.exec(String(sql)); if (m) locks.push(m[1]); return original(sql, params); };
    try {
      await repos.service.completeServiceInvoiceManually(no, { completionDate: '2026-12-02', technicianUserId: fx.user.user_id, notes: 'done' }, actor, false);
      const done = [...locks]; locks.length = 0;
      await repos.service.reverseManualServiceInvoiceCompletion(no, '2026-12-03', 'undo', actor);
      for (const seen of [done, locks]) {
        assert.ok(seen.indexOf('aic:sales-orders') >= 0 && seen.indexOf('aic:invoices') >= 0, `locks taken: ${seen.join(', ')}`);
        assert.ok(seen.indexOf('aic:sales-orders') < seen.indexOf('aic:invoices'), `wrong lock order: ${seen.join(' -> ')}`);
      }
    } finally { db.txQuery = original; }
  })],
  ['manual completion posts fulfillments and records them; reversal reverses them', inRolledBack(async () => {
    const order = await completableOrder();
    const no = 'TEST-INV-35';
    await create('service', payload('service', no, { customerId: order.customer_id, salesOrderId: order.sales_order_id, manualCategories: [], items: [item('SERVICE DONE', 1)] }));
    const actor = { userId: ACTOR, displayName: 'Test Actor' };
    await repos.service.completeServiceInvoiceManually(no, { completionDate: '2026-12-02', technicianUserId: fx.user.user_id, notes: 'done' }, actor, false);
    const data = (await header('service', no)).manual_completion_data;
    assert.equal(data.status, 'COMPLETED');
    assert.ok(data.fulfillmentIds.length > 0);
    assert.equal((await posted(order.sales_order_id, no)).length, data.fulfillmentIds.length);
    await assert.rejects(repos.service.completeServiceInvoiceManually(no, { completionDate: '2026-12-02', technicianUserId: fx.user.user_id, notes: 'again' }, actor, false), /already manually completed/);
    await repos.service.reverseManualServiceInvoiceCompletion(no, '2026-12-03', 'undo', actor);
    assert.equal((await header('service', no)).manual_completion_data.status, 'REVERSED');
    assert.equal((await posted(order.sales_order_id, no, 'REVERSAL')).length, data.fulfillmentIds.length);
  })],
  ['a failed fulfillment post leaves the invoice metadata and earlier postings unchanged', inRolledBack(async () => {
    const order = await completableOrder();
    const no = 'TEST-INV-36';
    await create('service', payload('service', no, { customerId: order.customer_id, salesOrderId: order.sales_order_id, manualCategories: [], items: [item('SERVICE DONE', 1)] }));
    const actor = { userId: ACTOR, displayName: 'Test Actor' };
    await repos.service.completeServiceInvoiceManually(no, { completionDate: '2026-12-02', technicianUserId: fx.user.user_id, notes: 'done' }, actor, false);
    const before = (await header('service', no)).manual_completion_data;
    const original = salesOrderService.postFulfillments;
    let calls = 0;
    // Replacing the completion posts a reversal first, then the new completion; the second post fails.
    await patched(salesOrderService, 'postFulfillments', async (...args) => { if (++calls === 2) throw new Error('post failed'); return original(...args); }, async () => {
      await assert.rejects(repos.service.completeServiceInvoiceManually(no, { completionDate: '2026-12-04', technicianUserId: fx.user.user_id, notes: 'replace' }, actor, true), /post failed/);
    });
    assert.equal(calls, 2);
    assert.deepEqual((await header('service', no)).manual_completion_data, before);
    assert.equal((await posted(order.sales_order_id, no)).length, before.fulfillmentIds.length);
    assert.equal((await posted(order.sales_order_id, no, 'REVERSAL')).length, 0, 'the reversal posted before the failure was rolled back');
  })],
  // ── Task 6: writers from other modules ──
  ['Customer PO change updates linked DRs', inRolledBack(async () => {
    if (!fx.dr) return console.log('     (skipped: no confirmed SALES_INVOICE order with a plain DR on staging)');
    await q("update aic.delivery_receipts set po_number = 'OLD-PO', sales_order_no = 'OLD-TR' where dr_number = $1", [fx.dr.dr_number]);
    const order = (await getOrderDetail(fx.dr.sales_order_id)).order;
    await deliverySheets.syncSalesOrderDeliveryReferences(fx.dr.sales_order_id);
    const [dr] = await q('select po_number, sales_order_no from aic.delivery_receipts where dr_number = $1', [fx.dr.dr_number]);
    assert.deepEqual([dr.po_number, dr.sales_order_no], [order.customerPONo || null, order.salesOrderNo]);
  })],
  ...forEachKind('Customer PO change updates direct invoices, but not TR_NUMBER or DR-linked ones', async (kind) => {
    const orderId = fx.order[kind].sales_order_id;
    const direct = await create(kind, payload(kind, 'TEST-INV-40', forOrder(kind, { items: [item('DIRECT', 10)] })));
    await create(kind, payload(kind, 'TEST-INV-41', { items: [item('TYPED TR', 10)], referenceMode: 'TR_NUMBER', poNo: 'OLD-PO', trNo: 'OLD-TR' }));
    await create(kind, payload(kind, 'TEST-INV-42', { items: [item('WITH DR', 10)], referenceMode: 'TR_NUMBER', poNo: 'OLD-PO', trNo: 'OLD-TR' }));
    const stale = (no, extra = '') => q(`update ${tables[kind][0]} set po_number = 'OLD-PO', tr_number = 'OLD-TR' ${extra} where invoice_no = $1`, [no]);
    await stale(direct.invoiceNo);
    await stale('TEST-INV-41', `, sales_order_id = '${orderId}'`);
    await stale('TEST-INV-42', fx.dr ? `, sales_order_id = '${orderId}', dr_number = ${fx.dr.dr_number}, reference_mode = 'SALES_ORDER'` : `, sales_order_id = '${orderId}'`);
    await repos[kind].syncSalesOrderServiceInvoiceReferences(orderId);
    const order = (await getOrderDetail(orderId)).order;
    const poTr = async (no) => { const r = await header(kind, no); return [r.po_number, r.tr_number]; };
    assert.deepEqual(await poTr(direct.invoiceNo), [order.customerPONo || null, order.salesOrderNo]);
    assert.deepEqual(await poTr('TEST-INV-41'), ['OLD-PO', 'OLD-TR']);
    if (fx.dr) assert.deepEqual(await poTr('TEST-INV-42'), ['OLD-PO', 'OLD-TR']);
  }),
  ['service report link writes report id and status', inRolledBack(async () => {
    await create('service', payload('service', 'TEST-INV-43'));
    await repos.service.syncServiceInvoiceReportLink('TEST-INV-43', 'SR-TEST-1', 'ACKNOWLEDGED');
    const row = await header('service', 'TEST-INV-43');
    assert.deepEqual([row.service_report_id, row.service_report_status, row.status], ['SR-TEST-1', 'ACKNOWLEDGED', 'created']);
    await repos.service.syncServiceInvoiceReportLink('NO-SUCH-INVOICE', 'SR-TEST-2', 'VOID'); // best effort: no error
  })],
  ['a failing discount allocation rolls back the Sales Order update', inRolledBack(async () => {
    const id = fx.order.service.sales_order_id;
    const before = (await getOrderDetail(id)).order;
    const original = serviceInvoiceSheets.syncSalesOrderInvoiceDiscounts;
    serviceInvoiceSheets.syncSalesOrderInvoiceDiscounts = async () => { throw new Error('allocation failed'); };
    try {
      await assert.rejects(salesOrderService.updateOrder({ userId: ACTOR, displayName: 'Test Actor' }, id, { commandId: crypto.randomUUID(), expectedVersion: before.version, remarks: 'CHANGED BY TEST' }), /allocation failed/);
    } finally { serviceInvoiceSheets.syncSalesOrderInvoiceDiscounts = original; }
    const after = (await getOrderDetail(id)).order;
    assert.deepEqual([after.remarks, after.version], [before.remarks, before.version]);
  })],
])).finally(closePool);
