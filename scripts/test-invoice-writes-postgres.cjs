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
const { getOrderDetail } = h.load('src/lib/salesOrders/service.ts');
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

const forEachKind = (label, body) => ['service', 'sales'].map((kind) => [`${label} (${kind})`, inRolledBack(() => body(kind))]);

run('invoice-writes-postgres', [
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
    await assert.rejects(create(kind, payload(kind, 'TEST-INV-4', forOrder(kind, { items: [item('TOO BIG', total * 2)] }))), /Sales Order|exceed|total/i);
    assert.equal(await header(kind, 'TEST-INV-4'), undefined);
    await create(kind, payload(kind, 'TEST-INV-5', forOrder(kind, { items: [item('FIRST', total * 0.4)] })));
    await assert.rejects(create(kind, payload(kind, 'TEST-INV-6', forOrder(kind, { items: [item('SECOND', total * 0.7)] }))), /Sales Order|exceed|total/i);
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
]).finally(closePool);
