/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test. */
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Staging database configuration required.');
const harness = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = harness.load('src/lib/db/postgres.ts');
const repository = harness.load('src/lib/serviceReports/repository.ts');
const writer = harness.load('src/lib/serviceReports/writer.ts');
const actor = 'test:service-reports';
const rollback = new Error('rollback');

async function inRolledBack(work) {
  await assert.rejects(db.inTransaction(actor, async () => {
    await work();
    throw rollback;
  }), error => error === rollback || (() => { throw error; })());
}

run('service-reports-postgres', [
  ['service report snapshot reads PostgreSQL', async () => {
    const [reports, sequences, commands, details] = await Promise.all([
      db.dbQuery('select count(*)::int count from aic.service_reports'),
      db.dbQuery('select count(*)::int count from aic.service_report_sequences'),
      db.dbQuery('select count(*)::int count from aic.service_report_commands'),
      db.dbQuery('select count(*)::int count from aic.water_treatment_report_details'),
    ]);
    assert.equal((await repository.readServiceReports()).length, reports[0].count);
    assert.equal((await repository.readServiceReportSequences()).length, sequences[0].count);
    assert.equal((await repository.readServiceReportCommands()).length, commands[0].count);
    assert.equal(details[0].count >= 0, true);
  }],
  ['service report create update delete and history roll back', () => inRolledBack(async () => {
    const reports = await repository.readServiceReports();
    assert.ok(reports.length);
    const existing = reports.find(report => report.status !== 'VOID') ?? reports[0];
    await writer.updateServiceReport({ ...existing, remarks: 'test rollback', version: existing.version + 1 }, existing.version);
    const [updated] = await db.txQuery('select remarks, version, updated_by from aic.service_reports where service_report_id = $1', [existing.serviceReportId]);
    assert.equal(updated.remarks, 'test rollback');
    assert.equal(Number(updated.version), existing.version + 1);
    assert.equal(updated.updated_by, actor);

    const created = {
      ...existing,
      serviceReportId: 'TEST-SR-ROLLBACK',
      serviceReportNo: 'AIC-SR-TEST',
      serviceInvoiceNo: `TEST-${Date.now()}`,
      status: 'DRAFT',
      version: 1,
      createdBy: actor,
      updatedBy: actor,
    };
    await writer.createServiceReport(created);
    const [header] = await db.txQuery('select service_report_id, created_by, updated_by from aic.service_reports where service_report_id = $1', [created.serviceReportId]);
    assert.equal(header.created_by, actor);
    assert.equal(header.updated_by, actor);

    await writer.appendServiceReportHistory({
      eventId: 'TEST-SR-EVENT',
      serviceReportId: created.serviceReportId,
      eventType: 'TEST',
      fromStatus: 'DRAFT',
      toStatus: 'DRAFT',
      changedFieldsJson: '{}',
      reason: '',
      commandId: '',
      actorUserId: actor,
      createdAt: new Date().toISOString(),
    });
    await writer.saveServiceReportCommand({
      commandId: 'TEST-SR-COMMAND',
      payloadHash: 'test',
      commandType: 'TEST',
      serviceReportId: created.serviceReportId,
      resultVersion: 1,
      resultJson: '{}',
      committedAt: new Date().toISOString(),
      actorUserId: actor,
    });

    const [event] = await db.txQuery('select event_id, actor_user_id from aic.service_report_history where event_id = $1', ['TEST-SR-EVENT']);
    const [command] = await db.txQuery('select command_id, actor_user_id from aic.service_report_commands where command_id = $1', ['TEST-SR-COMMAND']);
    assert.equal(event.actor_user_id, actor);
    assert.equal(command.actor_user_id, actor);

    await db.txQuery('delete from aic.service_report_history where event_id = $1', ['TEST-SR-EVENT']);
    await db.txQuery('delete from aic.service_report_commands where command_id = $1', ['TEST-SR-COMMAND']);
    await writer.deleteServiceReport(created.serviceReportId);
    const [deleted] = await db.txQuery('select count(*)::int count from aic.service_reports where service_report_id = $1', [created.serviceReportId]);
    assert.equal(deleted.count, 0);
  })],
  ['service report sequence writes under rollback', () => inRolledBack(async () => {
    const year = '2026';
    const current = await writer.readServiceReportSequence(year);
    const next = {
      sequenceKey: `AIC-SR-${year}`,
      prefix: 'AIC-SR',
      businessYear: year,
      lastNumber: (current?.lastNumber ?? 0) + 1,
      updatedAt: new Date().toISOString(),
    };
    await writer.writeServiceReportSequence(next);
    const [saved] = await db.txQuery('select last_number, updated_by from aic.service_report_sequences where sequence_key = $1', [next.sequenceKey]);
    assert.equal(Number(saved.last_number), next.lastNumber);
  })],
  ['water treatment detail upsert rolls back', () => inRolledBack(async () => {
    const [row] = await db.txQuery('select service_report_id from aic.water_treatment_report_details order by created_at nulls last limit 1');
    if (!row) return;
    const details = await repository.readWaterTreatmentDetails(row.service_report_id);
    assert.ok(details);
    await writer.upsertWaterTreatmentDetails({ ...details, remarks: 'test rollback' });
    const [saved] = await db.txQuery('select remarks, updated_by from aic.water_treatment_report_details where service_report_id = $1', [row.service_report_id]);
    assert.equal(saved.remarks, 'test rollback');
    assert.equal(saved.updated_by, actor);
  })],
  ['no leftover delivery receipt rows', async () => {
    const [{ count }] = await db.dbQuery('select count(*)::int count from aic.delivery_receipts where source_row is null');
    assert.equal(count, 0);
  }],
]).then(
  () => closePool(),
  async (error) => {
    await closePool();
    throw error;
  },
);
