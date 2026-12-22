/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test. */
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Staging database configuration required.');
const harness = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = harness.load('src/lib/db/postgres.ts');
const fti = harness.load('src/lib/ftiSheets.ts');
const fuelPrice = harness.load('src/lib/ftiFuelPrice.ts');
const toll = harness.load('src/lib/tollMatrix.ts');
const liquidations = harness.load('src/lib/liquidationSheets.ts');
const fieldWork = harness.load('src/lib/fieldWorkLogs.ts');
const attendance = harness.load('src/lib/attendance.ts');
const liquidationReturns = harness.load('src/lib/liquidationReturnSheets.ts');
const ftiLock = harness.load('src/lib/ftiWriteLock.ts');
const ftiRecalculation = harness.load('src/lib/ftiRecalculation.ts');
const ftiPdfJobs = harness.load('src/lib/ftiPdfJobs.ts');
const { randomUUID } = require('node:crypto');
const actor = 'test:fti-liquidation';
const rollback = new Error('rollback');
let rolledBackWorkLogId;
async function inRolledBack(work) {
  await assert.rejects(db.inTransaction(actor, async () => {
    await work();
    throw rollback;
  }), error => error === rollback || (() => { throw error; })());
}

run('fti-liquidation-postgres', [
  ['FTI request read matches database row count', async () => {
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.fti_requests');
    const requests = await fti.getAllFTIRequests();
    assert.equal(requests.length, count);
  }],
  ['FTI details, legs, and expenses match database counts', async () => {
    const [request] = await db.dbQuery("select control_no from aic.fti_details where nullif(control_no, '') is not null order by source_row limit 1");
    assert.ok(request);
    const [{ count: detailCount }] = await db.dbQuery('select count(*)::int count from aic.fti_details where control_no = $1', [request.control_no]);
    const details = await fti.getFTIDetails(request.control_no);
    assert.equal(details.length, detailCount);
    const detailId = details[0].detailId;
    const [{ count: legCount }] = await db.dbQuery('select count(*)::int count from aic.fti_legs where detail_id = $1', [detailId]);
    const [{ count: expenseCount }] = await db.dbQuery('select count(*)::int count from aic.fti_expenses where detail_id = $1', [detailId]);
    assert.equal((await fti.getFTILegs(detailId)).length, legCount);
    assert.equal((await fti.getFTIExpenses(detailId)).length, expenseCount);
  }],
  ['FTI fuel and full request include stored segments', async () => {
    const [fuel] = await db.dbQuery('select user_id, km_per_liter from aic.user_fuel_per_km where km_per_liter > 0 order by source_row limit 1');
    assert.ok(fuel);
    assert.equal(await fti.getKmPerLiter(fuel.user_id), Number(fuel.km_per_liter));
    const [segment] = await db.dbQuery("select control_no, detail_id, leg_id from aic.fti_segments where nullif(control_no, '') is not null order by source_row limit 1");
    assert.ok(segment);
    const full = await fti.getFTIRequestFull(segment.control_no);
    assert.ok(full);
    const leg = full.details.flatMap(detail => detail.legs).find(item => item.legId === segment.leg_id);
    assert.ok(leg);
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.fti_segments where leg_id = $1', [segment.leg_id]);
    assert.equal(leg.segments.length, count);
  }],
  ['global fuel price matches the stored setting', async () => {
    const [setting] = await db.dbQuery("select value from aic.fti_settings where key = 'globalFuelPrice'");
    assert.ok(setting);
    assert.equal(await fuelPrice.getGlobalFuelPrice(), Number(setting.value));
  }],
  ['toll matrix reads stored grid', async () => {
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.toll_matrix_rows');
    assert.ok(count > 1);
    const matrix = await toll.getTollMatrix();
    assert.ok(matrix.gates.length > 0);
    assert.equal((await toll.getExpresswayGroups()).length, toll.EXPRESSWAY_GROUPS.length);
    assert.deepEqual(await fti.getTollMatrix(), matrix);
    assert.deepEqual(await fti.getExpresswayGroups(), await toll.getExpresswayGroups());
  }],
  ['liquidations and receipts match database row counts', async () => {
    const [{ count: liquidationCount }] = await db.dbQuery('select count(*)::int count from aic.liquidations');
    const [{ count: receiptCount }] = await db.dbQuery('select count(*)::int count from aic.receipt_items');
    assert.equal((await liquidations.getAllLiquidations()).length, liquidationCount);
    assert.equal((await liquidations.getAllReceiptItems()).length, receiptCount);
  }],
  ['field work log read matches a user count', async () => {
    const [sample] = await db.dbQuery('select user_id from aic.field_work_logs order by source_row limit 1');
    assert.ok(sample);
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.field_work_logs where user_id = $1', [sample.user_id]);
    assert.equal((await fieldWork.getFieldWorkLogsByUser(sample.user_id, 1000)).length, count);
  }],
  ['attendance and field work writes audit and roll back', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    assert.ok(user);
    const before = await db.txQuery('select count(*)::int count from aic.attendance where user_id = $1', [user.user_id]);
    assert.equal(await attendance.recordAttendance(user.user_id, 'CLOCK_IN', 'TEST'), undefined);
    const after = await db.txQuery('select count(*)::int count from aic.attendance where user_id = $1', [user.user_id]);
    assert.equal(after[0].count, before[0].count + 1);
    const [attendanceAudit] = await db.txQuery('select created_by from aic.attendance where user_id = $1 and created_by = $2', [user.user_id, actor]);
    assert.equal(attendanceAudit.created_by, actor);
    const log = await fieldWork.createFieldWorkLog(user.user_id, { date: '2026-11-28', customer: 'TEST', workDescription: 'TEST', timeStart: '08:00', timeEnd: '09:00', customerRep: 'TEST', customerSignature: 'TEST' });
    rolledBackWorkLogId = log.workLogId;
    const [saved] = await db.txQuery('select created_by from aic.field_work_logs where work_log_id = $1', [log.workLogId]);
    assert.equal(saved.created_by, actor);
    assert.equal((await fieldWork.getFieldWorkLogsByUser(user.user_id)).some(item => item.workLogId === log.workLogId), true);
  })],
  ['attendance and field work rollback persisted nothing', async () => {
    const [attendanceRows] = await db.dbQuery('select count(*)::int count from aic.attendance where created_by = $1', [actor]);
    const [workRows] = await db.dbQuery('select count(*)::int count from aic.field_work_logs where work_log_id = $1', [rolledBackWorkLogId]);
    assert.equal(attendanceRows.count, 0);
    assert.equal(workRows.count, 0);
  }],
  ['liquidation return updates the keyed row and audit', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const id = randomUUID();
    await db.txQuery("insert into aic.liquidations (liquidation_id, user_id, total_amount, total_amount_requested, status) values ($1, $2, 100, 200, 'APPROVED')", [id, user.user_id]);
    const saved = await liquidationReturns.saveLiquidationReturn(id, user.user_id, '2026-11-28', { fileId: 'test-evidence', name: 'test.png' });
    assert.equal(saved.returnDate, '2026-11-28');
    const [row] = await db.txQuery('select return_date::text return_date, return_evidence_file_id, updated_by from aic.liquidations where liquidation_id = $1', [id]);
    assert.equal(row.return_date, '2026-11-28');
    assert.equal(row.return_evidence_file_id, 'test-evidence');
    assert.equal(row.updated_by, actor);
  })],
  ['FTI write lock uses a transaction advisory lock', () => inRolledBack(async () => {
    const [before] = await db.txQuery("select count(*)::int count from pg_locks where pid = pg_backend_pid() and locktype = 'advisory'");
    await ftiLock.withFTIWriteLock(async () => {
      assert.equal(ftiLock.isFTIWriteLocked(), true);
      const [during] = await db.txQuery("select count(*)::int count from pg_locks where pid = pg_backend_pid() and locktype = 'advisory'");
      assert.ok(during.count > before.count);
    });
  })],
  ['FTI workflow schema check uses the existing PostgreSQL schema', () => inRolledBack(async () => {
    assert.equal(await ftiRecalculation.ensureFTIWorkflowSchema(), undefined);
  })],
  ['FTI fuel recalculation updates keyed request and detail exactly', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    const detailId = randomUUID();
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status, fti_file_link, total_amount) values ($1, $2, 'DRAFT', 'test-link', 17)", [controlNo, user.user_id]);
    await db.txQuery("insert into aic.fti_details (detail_id, control_no, detail_date, kilometer, fuel_price, fuel_sub_total, toll_fee) values ($1, $2, '2099-01-01', 120, 1, 10, 5)", [detailId, controlNo]);
    await db.txQuery('insert into aic.fti_expenses (expense_id, detail_id, amount) values ($1, $2, 2)', [randomUUID(), detailId]);
    const price = 100;
    const rate = await fti.getKmPerLiter(user.user_id);
    const expectedFuel = Number((120 / rate * price).toFixed(2));
    const result = await ftiRecalculation.recalculateFTIFuel(price, new Date('2026-11-28T00:00:00Z'));
    assert.ok(result.affectedRequests >= 1);
    const [detail] = await db.txQuery('select fuel_price, fuel_sub_total from aic.fti_details where detail_id = $1', [detailId]);
    const [request] = await db.txQuery('select total_amount, pdf_status, pdf_retry_at, pdf_attempts from aic.fti_requests where control_no = $1', [controlNo]);
    const [setting] = await db.txQuery("select value from aic.fti_settings where key = 'globalFuelPrice'");
    assert.equal(Number(detail.fuel_price), price);
    assert.equal(Number(detail.fuel_sub_total), expectedFuel);
    assert.equal(Number(request.total_amount), expectedFuel + 7);
    assert.equal(request.pdf_status, 'PENDING');
    assert.equal(request.pdf_retry_at, null);
    assert.equal(request.pdf_attempts, 0);
    assert.equal(Number(setting.value), price);
  })],
  ['FTI request file link updates by control number', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status) values ($1, $2, 'DRAFT')", [controlNo, user.user_id]);
    assert.equal(await fti.updateFTIFileLink(controlNo, 'test-link'), undefined);
    const [saved] = await db.txQuery('select fti_file_link, updated_by from aic.fti_requests where control_no = $1', [controlNo]);
    assert.equal(saved.fti_file_link, 'test-link');
    assert.equal(saved.updated_by, actor);
  })],
  ['FTI status write marks linked PDF pending by control number', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status, fti_file_link, pdf_status) values ($1, $2, 'DRAFT', 'test-link', 'READY')", [controlNo, user.user_id]);
    assert.equal(await fti.updateFTIRequestStatus(controlNo, 'SAVED'), undefined);
    const [saved] = await db.txQuery('select status, pdf_status, pdf_retry_at, pdf_attempts from aic.fti_requests where control_no = $1', [controlNo]);
    assert.equal(saved.status, 'SAVED');
    assert.equal(saved.pdf_status, 'PENDING');
    assert.equal(saved.pdf_retry_at, null);
    assert.equal(saved.pdf_attempts, 0);
  })],
  ['FTI approval saves exact status and approval fields', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status, fti_file_link) values ($1, $2, 'SENT', 'test-link')", [controlNo, user.user_id]);
    assert.equal(await fti.updateFTIApproval(controlNo, 'approve', user.user_id, 'Test Approver', 'test-signature', 'approved'), undefined);
    const [saved] = await db.txQuery('select status, approved_by_user_id, approved_by_name, approved_by_signature_url, approved_date, approval_comment, pdf_status, pdf_attempts from aic.fti_requests where control_no = $1', [controlNo]);
    assert.equal(saved.status, 'APPROVED');
    assert.equal(saved.approved_by_user_id, user.user_id);
    assert.equal(saved.approved_by_name, 'Test Approver');
    assert.equal(saved.approved_by_signature_url, 'test-signature');
    assert.ok(saved.approved_date);
    assert.equal(saved.approval_comment, 'approved');
    assert.equal(saved.pdf_status, 'PENDING');
    assert.equal(saved.pdf_attempts, 0);
  })],
  ['legacy FTI list export is skipped on PostgreSQL', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status) values ($1, $2, 'APPROVED')", [controlNo, user.user_id]);
    await db.txQuery("insert into aic.fti_details (detail_id, control_no, detail_date, kilometer, fuel_price, fuel_sub_total, toll_fee) values ($1, $2, '2026-11-28', 10, 100, 100, 0)", [randomUUID(), controlNo]);
    assert.equal(await fti.exportFTIListOnApproval(controlNo), undefined);
  })],
  ['FTI withdrawal clears approval fields by control number', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status, approved_by_name, approval_comment) values ($1, $2, 'SENT', 'Old Name', 'Old Comment')", [controlNo, user.user_id]);
    assert.equal(await fti.withdrawFTIRequest(controlNo, user.user_id), undefined);
    const [saved] = await db.txQuery('select status, approved_by_user_id, approved_by_name, approved_by_signature_url, approved_date, approval_comment from aic.fti_requests where control_no = $1', [controlNo]);
    assert.equal(saved.status, 'DRAFT');
    assert.equal(saved.approved_by_user_id, null);
    assert.equal(saved.approved_by_name, null);
    assert.equal(saved.approved_by_signature_url, null);
    assert.equal(saved.approved_date, null);
    assert.equal(saved.approval_comment, null);
  })],
  ['FTI delete refuses a referenced draft and removes an empty one', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    const sibling = `test-${randomUUID()}`;
    const detailId = randomUUID();
    const legId = randomUUID();
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status) values ($1, $3, 'DRAFT'), ($2, $3, 'DRAFT')", [controlNo, sibling, user.user_id]);
    await db.txQuery("insert into aic.fti_details (detail_id, control_no, detail_date) values ($1, $2, '2026-11-28')", [detailId, controlNo]);
    await db.txQuery('insert into aic.fti_expenses (expense_id, detail_id) values ($1, $2)', [randomUUID(), detailId]);
    await db.txQuery('insert into aic.fti_legs (leg_id, detail_id, control_no) values ($1, $2, $3)', [legId, detailId, controlNo]);
    await db.txQuery('insert into aic.fti_segments (segment_id, leg_id, detail_id, control_no) values ($1, $2, $3, $4)', [randomUUID(), legId, detailId, controlNo]);
    await assert.rejects(fti.deleteFTIRequest(controlNo), /in use/);
    const [kept] = await db.txQuery('select count(*)::int count from aic.fti_requests where control_no = $1', [controlNo]);
    assert.equal(kept.count, 1);
    assert.equal(await fti.deleteFTIRequest(sibling), undefined);
    const [deleted] = await db.txQuery('select count(*)::int count from aic.fti_requests where control_no = $1', [sibling]);
    assert.equal(deleted.count, 0);
  })],
  ['FTI detail replacement computes exact fuel and request total', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    const oldDetailId = randomUUID();
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status) values ($1, $2, 'DRAFT')", [controlNo, user.user_id]);
    await db.txQuery("insert into aic.fti_details (detail_id, control_no, detail_date) values ($1, $2, '2026-11-28')", [oldDetailId, controlNo]);
    const price = await fuelPrice.getGlobalFuelPrice();
    const rate = await fti.getKmPerLiter(user.user_id);
    const expectedFuel = Number((120 / rate * price).toFixed(2));
    const saved = await fti.saveFTIDetails(controlNo, [{ date: '2026-11-29', itinerary: 'TEST', description: 'TEST', km: 120, fuelPrice: price, tollFee: 5 }]);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].fuelSubTotal, expectedFuel);
    const [old] = await db.txQuery('select count(*)::int count from aic.fti_details where detail_id = $1', [oldDetailId]);
    const [detail] = await db.txQuery('select fuel_sub_total, toll_fee from aic.fti_details where detail_id = $1', [saved[0].detailId]);
    const [request] = await db.txQuery('select total_amount from aic.fti_requests where control_no = $1', [controlNo]);
    assert.equal(old.count, 0);
    assert.equal(Number(detail.fuel_sub_total), expectedFuel);
    assert.equal(Number(detail.toll_fee), 5);
    assert.equal(Number(request.total_amount), expectedFuel + 5);
  })],
  ['FTI expense append preserves exact amount and total', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    const detailId = randomUUID();
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status) values ($1, $2, 'DRAFT')", [controlNo, user.user_id]);
    await db.txQuery("insert into aic.fti_details (detail_id, control_no, detail_date, fuel_sub_total, toll_fee) values ($1, $2, '2026-11-28', 10, 5)", [detailId, controlNo]);
    const saved = await fti.saveFTIExpenses(detailId, [{ miscCode: 'TEST', amount: 3.25 }]);
    assert.equal(saved.length, 1);
    const [expense] = await db.txQuery('select miscellaneous_code, amount from aic.fti_expenses where expense_id = $1', [saved[0].expenseId]);
    const [request] = await db.txQuery('select total_amount from aic.fti_requests where control_no = $1', [controlNo]);
    assert.equal(Number(expense.amount), 3.25);
    assert.equal(expense.miscellaneous_code, 'TEST');
    assert.equal(Number(request.total_amount), 18.25);
  })],
  ['FTI immediate detail save creates request, leg, segment and expense', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    const price = await fuelPrice.getGlobalFuelPrice();
    const rate = await fti.getKmPerLiter(user.user_id);
    const expectedFuel = Number((120 / rate * price).toFixed(2));
    const saved = await fti.appendFTIDetail(controlNo, {
      date: '2026-11-29', itinerary: 'test trip', description: 'test work', km: 120,
      fuelPrice: price, tollFee: 5, expenses: [{ miscCode: 'TEST', amount: 3.25 }],
      legs: [{ originName: 'origin', originAddress: 'address', destName: 'dest', destAddress: 'address', tollFee: 4, distanceKm: 120,
        segments: [{ group: 'NLEX', entry: 'A', exit: 'B', tollFee: 4 }] }],
    }, user.user_id);
    assert.equal(saved.controlNo, controlNo);
    const [request] = await db.txQuery('select status, total_amount from aic.fti_requests where control_no = $1', [controlNo]);
    const [detail] = await db.txQuery('select itinerary, fuel_sub_total from aic.fti_details where detail_id = $1', [saved.detailId]);
    const [leg] = await db.txQuery('select toll_fee from aic.fti_legs where detail_id = $1', [saved.detailId]);
    const [segment] = await db.txQuery('select toll_fee from aic.fti_segments where detail_id = $1', [saved.detailId]);
    const [expense] = await db.txQuery('select amount from aic.fti_expenses where detail_id = $1', [saved.detailId]);
    assert.equal(request.status, 'DRAFT');
    assert.equal(Number(request.total_amount), expectedFuel + 5 + 3.25);
    assert.equal(detail.itinerary, 'TEST TRIP');
    assert.equal(Number(detail.fuel_sub_total), expectedFuel);
    assert.equal(Number(leg.toll_fee), 4);
    assert.equal(Number(segment.toll_fee), 4);
    assert.equal(Number(expense.amount), 3.25);
  })],
  ['FTI detail edit keeps its ID and replaces child values', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    const detailId = randomUUID();
    const oldLegId = randomUUID();
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status) values ($1, $2, 'DRAFT')", [controlNo, user.user_id]);
    await db.txQuery("insert into aic.fti_details (detail_id, control_no, detail_date, fuel_sub_total) values ($1, $2, '2026-11-28', 1)", [detailId, controlNo]);
    await db.txQuery('insert into aic.fti_expenses (expense_id, detail_id, amount) values ($1, $2, 2)', [randomUUID(), detailId]);
    await db.txQuery('insert into aic.fti_legs (leg_id, detail_id, control_no) values ($1, $2, $3)', [oldLegId, detailId, controlNo]);
    await db.txQuery('insert into aic.fti_segments (segment_id, leg_id, detail_id, control_no) values ($1, $2, $3, $4)', [randomUUID(), oldLegId, detailId, controlNo]);
    const price = await fuelPrice.getGlobalFuelPrice();
    const rate = await fti.getKmPerLiter(user.user_id);
    const expectedFuel = Number((60 / rate * price).toFixed(2));
    assert.equal(await fti.updateFTIDetail(controlNo, detailId, {
      date: '2026-11-29', itinerary: 'new route', description: 'new work', km: 60, fuelPrice: price, tollFee: 7,
      expenses: [{ miscCode: 'NEW', amount: 3.5 }],
      legs: [{ originName: 'A', originAddress: 'A', destName: 'B', destAddress: 'B', tollFee: 6, distanceKm: 60,
        segments: [{ group: 'NLEX', entry: 'A', exit: 'B', tollFee: 6 }] }],
    }, user.user_id), undefined);
    const [detail] = await db.txQuery('select itinerary, fuel_sub_total from aic.fti_details where detail_id = $1', [detailId]);
    const [expense] = await db.txQuery('select count(*)::int count, max(amount) amount from aic.fti_expenses where detail_id = $1', [detailId]);
    const [leg] = await db.txQuery('select count(*)::int count, max(toll_fee) toll_fee from aic.fti_legs where detail_id = $1', [detailId]);
    const [segment] = await db.txQuery('select count(*)::int count from aic.fti_segments where detail_id = $1', [detailId]);
    const [request] = await db.txQuery('select total_amount from aic.fti_requests where control_no = $1', [controlNo]);
    assert.equal(detail.itinerary, 'NEW ROUTE');
    assert.equal(Number(detail.fuel_sub_total), expectedFuel);
    assert.equal(expense.count, 1);
    assert.equal(Number(expense.amount), 3.5);
    assert.equal(leg.count, 1);
    assert.equal(Number(leg.toll_fee), 6);
    assert.equal(segment.count, 1);
    assert.equal(Number(request.total_amount), expectedFuel + 7 + 3.5);
  })],
  ['FTI detail and draft deletes remove their legs, segments and expenses', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    const first = randomUUID();
    const second = randomUUID();
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status) values ($1, $2, 'DRAFT')", [controlNo, user.user_id]);
    await db.txQuery("insert into aic.fti_details (detail_id, control_no, detail_date, fuel_sub_total) values ($1, $3, '2026-11-28', 10), ($2, $3, '2026-11-29', 5)", [first, second, controlNo]);
    for (const detailId of [first, second]) {
      const legId = randomUUID();
      await db.txQuery('insert into aic.fti_expenses (expense_id, detail_id, amount) values ($1, $2, 2)', [randomUUID(), detailId]);
      await db.txQuery('insert into aic.fti_legs (leg_id, detail_id, control_no) values ($1, $2, $3)', [legId, detailId, controlNo]);
      await db.txQuery('insert into aic.fti_segments (segment_id, leg_id, detail_id, control_no) values ($1, $2, $3, $4)', [randomUUID(), legId, detailId, controlNo]);
    }
    const count = async (table, column, value) => (await db.txQuery(`select count(*)::int count from aic.${table} where ${column} = $1`, [value]))[0].count;
    assert.equal(await fti.deleteFTIDetailRow(first), undefined);
    for (const table of ['fti_details', 'fti_expenses', 'fti_legs', 'fti_segments']) {
      assert.equal(await count(table, 'detail_id', first), 0);
      assert.equal(await count(table, 'detail_id', second), 1);
    }
    const [request] = await db.txQuery('select total_amount from aic.fti_requests where control_no = $1', [controlNo]);
    assert.equal(Number(request.total_amount), 7);
    await fti.deleteFTIRequest(controlNo);
    assert.equal(await count('fti_requests', 'control_no', controlNo), 0);
    assert.equal(await count('fti_segments', 'control_no', controlNo), 0);
  })],
  ['FTI full save replaces rows and preserves submitted total', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    const oldDetailId = randomUUID();
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status) values ($1, $2, 'DRAFT')", [controlNo, user.user_id]);
    await db.txQuery("insert into aic.fti_details (detail_id, control_no, detail_date) values ($1, $2, '2026-11-28')", [oldDetailId, controlNo]);
    const price = await fuelPrice.getGlobalFuelPrice();
    const rate = await fti.getKmPerLiter(user.user_id);
    const expectedFuel = Number((60 / rate * price).toFixed(2));
    assert.equal(await fti.saveFullFTIRequest(controlNo, 'SUBMITTED', [
      { date: '2026-11-29', itinerary: 'test trip', description: 'work', km: 60, fuelPrice: price, tollFee: 7,
        expenses: [{ miscCode: 'TEST', amount: 3.5 }] },
    ], user.user_id), undefined);
    const [request] = await db.txQuery('select status, total_amount from aic.fti_requests where control_no = $1', [controlNo]);
    const [details] = await db.txQuery('select count(*)::int count, max(fuel_sub_total) fuel from aic.fti_details where control_no = $1', [controlNo]);
    const [old] = await db.txQuery('select count(*)::int count from aic.fti_details where detail_id = $1', [oldDetailId]);
    assert.equal(request.status, 'SUBMITTED');
    assert.equal(Number(request.total_amount), expectedFuel + 7 + 3.5);
    assert.equal(details.count, 1);
    assert.equal(Number(details.fuel), expectedFuel);
    assert.equal(old.count, 0);
  })],
  ['legacy FTI entry submission uses the keyed full save', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id, full_name from aic.users where nullif(full_name, \'\') is not null order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    const price = await fuelPrice.getGlobalFuelPrice();
    const rate = await fti.getKmPerLiter(user.user_id);
    const expectedFuel = Number((60 / rate * price).toFixed(2));
    await fti.submitFTIEntries([{ technician: user.full_name, date: '2026-11-29', itinerary: 'test trip', description: 'work',
      kilometer: '60', fuelPrice: String(price), tollFee: '7', miscellaneous: 'CODE1, CODE2', miscAmount: '3.50', ftiRef: controlNo, status: 'SAVED' }]);
    const [request] = await db.txQuery('select user_id, status, total_amount from aic.fti_requests where control_no = $1', [controlNo]);
    const [expenses] = await db.txQuery('select count(*)::int count, sum(amount) total from aic.fti_expenses where detail_id in (select detail_id from aic.fti_details where control_no = $1)', [controlNo]);
    assert.equal(request.user_id, user.user_id);
    assert.equal(request.status, 'SAVED');
    assert.equal(Number(request.total_amount), expectedFuel + 7 + 3.5);
    assert.equal(expenses.count, 2);
    assert.equal(Number(expenses.total), 3.5);
  })],
  ['FTI PDF queue records pending', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const controlNo = `test-${randomUUID()}`;
    await db.txQuery("insert into aic.fti_requests (control_no, user_id, status) values ($1, $2, 'DRAFT')", [controlNo, user.user_id]);
    await ftiPdfJobs.queueFTIPdf(controlNo);
    const [saved] = await db.txQuery('select pdf_status, pdf_retry_at, pdf_attempts from aic.fti_requests where control_no = $1', [controlNo]);
    assert.equal(saved.pdf_status, 'PENDING');
    assert.equal(saved.pdf_retry_at, null);
    assert.equal(saved.pdf_attempts, 0);
  })],
  ['liquidation draft creates unique Other records with exact advance', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const first = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '', totalAmountRequested: 250.75 });
    const second = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '', totalAmountRequested: 250.75 });
    assert.notEqual(first.liquidationId, second.liquidationId);
    const [saved] = await db.txQuery('select total_amount_requested, status, created_by from aic.liquidations where liquidation_id = $1', [first.liquidationId]);
    assert.equal(Number(saved.total_amount_requested), 250.75);
    assert.equal(saved.status, 'SAVED');
    assert.equal(saved.created_by, actor);
  })],
  ['liquidation advance update checks owner and stores exact amount', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '', totalAmountRequested: 100 });
    await assert.rejects(liquidations.updateLiquidationRequestedAmount(draft.liquidationId, 1, 'other-user'), /own liquidation/);
    assert.equal(await liquidations.updateLiquidationRequestedAmount(draft.liquidationId, 275.25, user.user_id), undefined);
    const [saved] = await db.txQuery('select total_amount_requested, updated_by from aic.liquidations where liquidation_id = $1', [draft.liquidationId]);
    assert.equal(Number(saved.total_amount_requested), 275.25);
    assert.equal(saved.updated_by, actor);
  })],
  ['liquidation receipt append stores exact amount and total', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '', totalAmountRequested: 200 });
    const result = await liquidations.addReceiptItems(draft.liquidationId, [{
      date: '2026-11-28', description: 'test meal', siNumber: 'T-1', nonVatReason: 'Other: test', category: 'TEST', amount: 123.45, grossAmount: 125.5,
      supplierName: 'Test Supplier', address: 'Test Address',
    }], user.user_id);
    assert.equal(result.added.length, 1);
    const [receipt] = await db.txQuery('select amount, gross_amount, created_by from aic.receipt_items where receipt_item_id = $1', [result.added[0].receiptItemId]);
    const [parent] = await db.txQuery('select total_amount, updated_by from aic.liquidations where liquidation_id = $1', [draft.liquidationId]);
    assert.equal(Number(receipt.amount), 123.45);
    assert.equal(Number(receipt.gross_amount), 125.5);
    assert.equal(receipt.created_by, actor);
    assert.equal(Number(parent.total_amount), 125.5);
    assert.equal(parent.updated_by, actor);
  })],
  ['liquidation receipt replacement validates before deleting old rows', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '', totalAmountRequested: 200 });
    const old = await liquidations.addReceiptItems(draft.liquidationId, [{
      date: '2026-11-28', description: 'old', siNumber: 'T-1', nonVatReason: 'Other: test', category: 'TEST', amount: 20,
      supplierName: 'Test Supplier', address: 'Test Address',
    }], user.user_id);
    await assert.rejects(liquidations.replaceReceiptItems(draft.liquidationId, [{
      date: '2026-11-28', description: 'invalid', siNumber: 'T-2', nonVatReason: 'Other: test', category: '', amount: 999,
      supplierName: 'Test Supplier', address: 'Test Address',
    }], user.user_id), /Category is required/);
    const [preserved] = await db.txQuery('select count(*)::int count from aic.receipt_items where receipt_item_id = $1', [old.added[0].receiptItemId]);
    assert.equal(preserved.count, 1);
    await liquidations.replaceReceiptItems(draft.liquidationId, [{
      date: '2026-11-29', description: 'new', siNumber: 'T-1', nonVatReason: 'Other: test', category: 'TEST', amount: 55.25,
      supplierName: 'Test Supplier', address: 'Test Address',
    }], user.user_id);
    const [receipt] = await db.txQuery('select count(*)::int count, max(amount) amount from aic.receipt_items where liquidation_id = $1', [draft.liquidationId]);
    const [parent] = await db.txQuery('select total_amount from aic.liquidations where liquidation_id = $1', [draft.liquidationId]);
    assert.equal(receipt.count, 1);
    assert.equal(Number(receipt.amount), 55.25);
    assert.equal(Number(parent.total_amount), 55.25);
  })],
  ['liquidation status and approval save exact decision fields', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '', totalAmountRequested: 200 });
    await liquidations.updateLiquidationStatus(draft.liquidationId, 'REQUESTED_FOR_CHANGE', user.user_id);
    const [changed] = await db.txQuery('select status from aic.liquidations where liquidation_id = $1', [draft.liquidationId]);
    assert.equal(changed.status, 'REQUESTED_FOR_CHANGE');
    await db.txQuery("update aic.liquidations set status = 'SUBMITTED' where liquidation_id = $1", [draft.liquidationId]);
    await liquidations.updateLiquidationApproval(draft.liquidationId, 'approve', user.user_id, 'Test Approver', 'test-signature', 'approved');
    const [approved] = await db.txQuery('select status, approved_by_user_id, approved_by_name, approved_by_signature_url, approved_date, approval_comment, updated_by from aic.liquidations where liquidation_id = $1', [draft.liquidationId]);
    assert.equal(approved.status, 'APPROVED');
    assert.equal(approved.approved_by_user_id, user.user_id);
    assert.equal(approved.approved_by_name, 'Test Approver');
    assert.equal(approved.approved_by_signature_url, 'test-signature');
    assert.ok(approved.approved_date);
    assert.equal(approved.approval_comment, 'approved');
    assert.equal(approved.updated_by, actor);
  })],
  ['liquidation linkage updates the keyed draft and requested amount', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const [request] = await db.txQuery("select f.control_no, f.total_amount from aic.fti_requests f where not exists (select 1 from aic.liquidations l where l.control_no = f.control_no) and f.total_amount > 0 order by f.source_row limit 1");
    assert.ok(request);
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '', totalAmountRequested: 20 });
    await assert.rejects(liquidations.updateLiquidationControlNo(draft.liquidationId, request.control_no, 'other-user'), /own liquidations/);
    await liquidations.updateLiquidationControlNo(draft.liquidationId, request.control_no, user.user_id);
    const [linked] = await db.txQuery('select control_no, total_amount_requested, updated_by from aic.liquidations where liquidation_id = $1', [draft.liquidationId]);
    assert.equal(linked.control_no, request.control_no);
    assert.equal(Number(linked.total_amount_requested), Number(request.total_amount));
    assert.equal(linked.updated_by, actor);
    await liquidations.updateLiquidationControlNo(draft.liquidationId, '', user.user_id);
    const [unlinked] = await db.txQuery('select control_no, total_amount_requested from aic.liquidations where liquidation_id = $1', [draft.liquidationId]);
    assert.equal(unlinked.control_no, null);
    assert.equal(unlinked.total_amount_requested, null);
  })],
  ['liquidation withdrawal clears approval by primary key', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '' });
    await db.txQuery("update aic.liquidations set status = 'SUBMITTED', approved_by_user_id = $2, approved_by_name = 'test' where liquidation_id = $1", [draft.liquidationId, user.user_id]);
    await assert.rejects(liquidations.withdrawLiquidation(draft.liquidationId, user.user_id), /approver has already been assigned/);
    await liquidations.withdrawLiquidation(draft.liquidationId, user.user_id, true);
    const [saved] = await db.txQuery('select status, approved_by_user_id, approved_by_name, updated_by from aic.liquidations where liquidation_id = $1', [draft.liquidationId]);
    assert.equal(saved.status, 'SAVED');
    assert.equal(saved.approved_by_user_id, null);
    assert.equal(saved.approved_by_name, null);
    assert.equal(saved.updated_by, actor);
  })],
  ['liquidation delete refuses referenced drafts and removes empty ones', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '' });
    await assert.rejects(liquidations.deleteLiquidation(draft.liquidationId, 'other-user'), /own liquidations/);
    await liquidations.addReceiptItems(draft.liquidationId, [{ date: '2026-11-28', description: 'test', siNumber: 'T-1', nonVatReason: 'Other: test', category: 'TEST', amount: 1, supplierName: 'Test Supplier', address: 'Test Address' }], user.user_id);
    await assert.rejects(liquidations.deleteLiquidation(draft.liquidationId, user.user_id), /in use/);
    const [preserved] = await db.txQuery('select count(*)::int count from aic.liquidations where liquidation_id = $1', [draft.liquidationId]);
    assert.equal(preserved.count, 1);
    const empty = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '' });
    await liquidations.deleteLiquidation(empty.liquidationId, user.user_id);
    const [removed] = await db.txQuery('select count(*)::int count from aic.liquidations where liquidation_id = $1', [empty.liquidationId]);
    assert.equal(removed.count, 0);
  })],
  ['receipt fields from the non-VAT rules are stored and read back', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '', totalAmountRequested: 200 });
    const { added } = await liquidations.addReceiptItems(draft.liquidationId, [
      { date: '2026-11-28', description: 'no number', noReceiptNumber: true, nonVatReason: 'Other: test', category: 'TEST', amount: 10, supplierName: 'S', address: 'A' },
      { date: '2026-11-28', description: 'with number', siNumber: 'T-9', nonVatReason: 'Other: test', category: 'TEST', amount: 20, supplierName: 'S', address: 'A' },
    ], user.user_id);
    const [row] = await db.txQuery('select no_receipt_number, non_vat_reason, fti_control_no from aic.receipt_items where receipt_item_id = $1', [added[0].receiptItemId]);
    assert.deepEqual([row.no_receipt_number, row.non_vat_reason, row.fti_control_no], [true, 'Other: test', null]);
    const [numbered] = await db.txQuery('select si_number, supplier_name from aic.receipt_items where receipt_item_id = $1', [added[1].receiptItemId]);
    assert.deepEqual([numbered.si_number, numbered.supplier_name], ['T-9', 'S'], 'text is stored as typed, without the Sheets text prefix');
    const read = (await liquidations.getAllReceiptItems()).find((item) => item.receiptItemId === added[0].receiptItemId);
    assert.deepEqual([read.noReceiptNumber, read.nonVatReason], [true, 'Other: test']);
  })],
  ['linking an FTI keeps each receipt FTIControlNo in step', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const [fti] = await db.txQuery('select control_no from aic.fti_requests where control_no not in (select control_no from aic.liquidations where control_no is not null) limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '' });
    const { added } = await liquidations.addReceiptItems(draft.liquidationId, [{ date: '2026-11-28', description: 'x', siNumber: 'T-1', nonVatReason: 'Other: test', category: 'TEST', amount: 5, supplierName: 'S', address: 'A' }], user.user_id);
    await liquidations.updateLiquidationControlNo(draft.liquidationId, fti.control_no, user.user_id);
    assert.equal((await db.txQuery('select fti_control_no from aic.receipt_items where receipt_item_id = $1', [added[0].receiptItemId]))[0].fti_control_no, fti.control_no);
    await liquidations.updateLiquidationControlNo(draft.liquidationId, '', user.user_id);
    assert.equal((await db.txQuery('select fti_control_no from aic.receipt_items where receipt_item_id = $1', [added[0].receiptItemId]))[0].fti_control_no, null);
  })],
  ['a Non-VAT receipt is confirmed once, only on a submitted liquidation', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '' });
    const { added } = await liquidations.addReceiptItems(draft.liquidationId, [{ date: '2026-11-28', description: 'x', siNumber: 'T-1', nonVatReason: 'Other: test', category: 'TEST', amount: 5, supplierName: 'S', address: 'A' }], user.user_id);
    const id = added[0].receiptItemId;
    await assert.rejects(liquidations.confirmNonVatReceipt(draft.liquidationId, id, 'approver-1'), /submitted liquidations/);
    await db.txQuery("update aic.liquidations set status = 'SUBMITTED' where liquidation_id = $1", [draft.liquidationId]);
    const first = await liquidations.confirmNonVatReceipt(draft.liquidationId, id, 'approver-1');
    assert.equal(first.confirmedBy, 'approver-1');
    const [stored] = await db.txQuery('select non_vat_confirmed_by, non_vat_confirmed_at from aic.receipt_items where receipt_item_id = $1', [id]);
    assert.equal(stored.non_vat_confirmed_by, 'approver-1');
    assert.ok(stored.non_vat_confirmed_at);
    const again = await liquidations.confirmNonVatReceipt(draft.liquidationId, id, 'approver-2');
    assert.equal(again.confirmedBy, 'approver-1', 'a second confirmation changes nothing');
    await assert.rejects(liquidations.confirmNonVatReceipt(draft.liquidationId, 'no-such-receipt', 'approver-1'), /Receipt not found/);
    await liquidations.sendBackNonVatReceipt(draft.liquidationId, id, 'wrong supplier', 'approver-1');
    assert.equal((await db.txQuery('select status from aic.liquidations where liquidation_id = $1', [draft.liquidationId]))[0].status, 'REQUESTED_FOR_CHANGE');
  })],
  ['references on an approved liquidation are corrected in place', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '' });
    const { added } = await liquidations.addReceiptItems(draft.liquidationId, [{ date: '2026-11-28', description: 'x', siNumber: 'T-1', nonVatReason: 'Other: test', category: 'TEST', amount: 5, grossAmount: 5, supplierName: 'S', address: 'A' }], user.user_id);
    const id = added[0].receiptItemId;
    const edit = { receiptItemId: id, date: '2026-11-27', vatApplied: false, siNumber: 'T-2', bsNumber: '', orNumber: '', drNumber: '', crNumber: '', refNo: '', checkNo: '', cvNo: '', tin: '123', supplierName: 'S2', address: 'A2' };
    await assert.rejects(liquidations.updateReceiptReferences(draft.liquidationId, [edit], 'admin-1'), /approved liquidations/);
    await db.txQuery("update aic.liquidations set status = 'APPROVED' where liquidation_id = $1", [draft.liquidationId]);
    const [before] = await db.txQuery('select amount, gross_amount, created_by from aic.receipt_items where receipt_item_id = $1', [id]);
    const result = await liquidations.updateReceiptReferences(draft.liquidationId, [edit], 'admin-1');
    assert.equal(result.length, 1);
    const [after] = await db.txQuery("select si_number, supplier_name, tin, receipt_date::text d, amount, gross_amount, created_by from aic.receipt_items where receipt_item_id = $1", [id]);
    assert.deepEqual([after.si_number, after.supplier_name, after.tin, after.d], ['T-2', 'S2', '123', '2026-11-27']);
    assert.deepEqual([Number(after.amount), Number(after.gross_amount), after.created_by], [Number(before.amount), Number(before.gross_amount), before.created_by]);
    await assert.rejects(liquidations.updateReceiptReferences(draft.liquidationId, [{ ...edit, receiptItemId: 'nope' }], 'admin-1'), /Receipt not found/);
  })],
  ['submitting refuses an incomplete receipt and never auto-approves an unconfirmed Non-VAT one', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '' });
    const { added } = await liquidations.addReceiptItems(draft.liquidationId, [{ date: '2026-11-28', description: 'x', siNumber: 'T-1', nonVatReason: 'Other: test', category: 'TEST', amount: 5, supplierName: 'S', address: 'A' }], user.user_id);
    // A receipt with no number and no "no number" tick is incomplete (saved here directly, around the form's checks).
    await db.txQuery('update aic.receipt_items set si_number = null where receipt_item_id = $1', [added[0].receiptItemId]);
    await assert.rejects(liquidations.updateLiquidationStatus(draft.liquidationId, 'SUBMITTED', user.user_id), /Enter a reference number/);
    assert.equal((await db.txQuery('select status from aic.liquidations where liquidation_id = $1', [draft.liquidationId]))[0].status, 'SAVED');
    await db.txQuery("update aic.receipt_items set si_number = 'T-1' where receipt_item_id = $1", [added[0].receiptItemId]);
    await db.txQuery('update aic.users set requires_approval = false where user_id = $1', [user.user_id]);
    // Not auto-approved: it goes looking for an approver instead (none is configured for this user).
    await assert.rejects(liquidations.updateLiquidationStatus(draft.liquidationId, 'SUBMITTED', user.user_id), /No approver is configured/);
    assert.notEqual((await db.txQuery('select status from aic.liquidations where liquidation_id = $1', [draft.liquidationId]))[0].status, 'APPROVED', 'an unconfirmed Non-VAT receipt must wait for a manager');
  })],
  ['an approval is refused while a Non-VAT receipt is unconfirmed, then allowed once confirmed', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: '' });
    const { added } = await liquidations.addReceiptItems(draft.liquidationId, [{ date: '2026-11-28', description: 'x', siNumber: 'T-1', nonVatReason: 'Other: test', category: 'TEST', amount: 5, supplierName: 'S', address: 'A' }], user.user_id);
    await db.txQuery("update aic.liquidations set status = 'SUBMITTED' where liquidation_id = $1", [draft.liquidationId]);
    await assert.rejects(liquidations.updateLiquidationApproval(draft.liquidationId, 'approve', 'approver-1', 'Approver'), /Non-VAT has not been confirmed/);
    assert.equal((await db.txQuery('select status from aic.liquidations where liquidation_id = $1', [draft.liquidationId]))[0].status, 'SUBMITTED');
    await liquidations.confirmNonVatReceipt(draft.liquidationId, added[0].receiptItemId, 'approver-1');
    await liquidations.updateLiquidationApproval(draft.liquidationId, 'approve', 'approver-1', 'Approver');
    assert.equal((await db.txQuery('select status from aic.liquidations where liquidation_id = $1', [draft.liquidationId]))[0].status, 'APPROVED');
  })],
  ['replacing receipts keeps the FTI link and unchanged Non-VAT confirmations', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const [fti] = await db.txQuery('select control_no from aic.fti_requests where control_no not in (select control_no from aic.liquidations where control_no is not null) limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: fti.control_no });
    const item = { date: '2026-11-28', description: 'x', siNumber: 'T-1', nonVatReason: 'Other: test', category: 'TEST', amount: 5, supplierName: 'S', address: 'A' };
    const { added } = await liquidations.addReceiptItems(draft.liquidationId, [item], user.user_id);
    await db.txQuery("update aic.liquidations set status = 'SUBMITTED' where liquidation_id = $1", [draft.liquidationId]);
    await liquidations.confirmNonVatReceipt(draft.liquidationId, added[0].receiptItemId, 'approver-1');
    await db.txQuery("update aic.liquidations set status = 'REQUESTED_FOR_CHANGE' where liquidation_id = $1", [draft.liquidationId]);
    await liquidations.replaceReceiptItems(draft.liquidationId, [item, { ...item, description: 'second', siNumber: 'T-2' }], user.user_id);
    const rows = await db.txQuery('select description, fti_control_no, non_vat_confirmed_by from aic.receipt_items where liquidation_id = $1 order by description', [draft.liquidationId]);
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.fti_control_no === fti.control_no), 'every receipt keeps the FTI link');
    assert.deepEqual(rows.map((row) => row.non_vat_confirmed_by), [null, 'approver-1'], 'only the unchanged receipt keeps its confirmation');
  })],
  ['a receipt text that starts with an apostrophe is stored as typed', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const [fti] = await db.txQuery('select control_no from aic.fti_requests where control_no not in (select control_no from aic.liquidations where control_no is not null) limit 1');
    const draft = await liquidations.createLiquidationDraft({ userId: user.user_id, controlNo: fti.control_no });
    await liquidations.addReceiptItems(draft.liquidationId, [{ date: '2026-11-28', description: "'quoted' goods", siNumber: "'T-9", nonVatReason: 'Other: test', category: 'TEST', amount: 5, supplierName: "'S Co", address: 'A' }], user.user_id);
    const [row] = await db.txQuery('select description, si_number, supplier_name from aic.receipt_items where liquidation_id = $1', [draft.liquidationId]);
    assert.deepEqual([row.description, row.si_number, row.supplier_name], ["'QUOTED' GOODS", "'T-9", "'S CO"]);
  })],
  ['no leftover delivery receipt rows', async () => {
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.delivery_receipts where source_row is null');
    assert.equal(count, 0);
  }],
]).then(() => closePool(), async (error) => { await closePool(); throw error; });
