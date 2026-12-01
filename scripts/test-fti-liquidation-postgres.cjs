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
  ['no leftover delivery receipt rows', async () => {
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.delivery_receipts where source_row is null');
    assert.equal(count, 0);
  }],
]).then(() => closePool(), async (error) => { await closePool(); throw error; });
