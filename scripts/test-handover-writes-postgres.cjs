/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database. */
// Document Tracker writes on PostgreSQL (invoices plan, Task 1). Every case runs in a rolled-back transaction.
//   node --env-file=.env.local scripts/test-handover-writes-postgres.cjs
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) { console.log('SKIP handover-writes-postgres: no STAGING_APP_DATABASE_URL'); process.exit(0); }
const cookieJar = new Map();
class NextResponse { static json(body, init = {}) { return new Response(JSON.stringify(body), { status: init.status ?? 200, headers: { 'content-type': 'application/json' } }); } }
const h = createHarness({
  'next/headers': { cookies: async () => ({ get: (n) => (cookieJar.has(n) ? { value: cookieJar.get(n) } : undefined), set: () => {}, delete: () => {} }) },
  'next/server': { NextResponse },
});
const db = h.load('src/lib/db/postgres.ts');
const sheet = h.load('src/lib/documentHandoverSheets.ts');
const { DOCUMENT_RECEIVE_AND_VERIFY_USER_ID } = h.load('src/lib/documentHandoverWorkflow.ts');
const { commitDocumentWithHandover } = h.load('src/lib/documentHandoverCommit.ts');
const ACTOR = 'test:handover-writes';
const ROLLBACK = new Error('rollback');
const inRolledBack = (fn) => async () => {
  try { await db.inTransaction(ACTOR, async () => { await fn(); throw ROLLBACK; }); }
  catch (e) { if (e !== ROLLBACK) throw e; return; }
  throw new Error('transaction was not rolled back');
};

let users;
const A = '900001', B = '900002';
const input = (documentNumber, user = users[0], extra = {}) => ({ documentType: 'delivery_receipt', documentNumber, customerName: 'Test Customer', assignedToId: user.user_id, assignedToName: user.full_name, ...extra });
const create = (...inputs) => sheet.createDocumentHandovers(inputs, users[0].user_id, 'Test Admin');
const rows = (documentNumber) => db.txQuery(
  "select id, technician_id, status, notes, returned_by, received_by_after_sales, verified_by, unassigned_by from aic.document_handovers where document_type = 'delivery_receipt' and document_number = $1 order by status desc, id", [documentNumber]);
const automatic = (documentNumber, user) => sheet.ensureAutomaticDocumentHandover({ ...input(documentNumber, user), assignedBy: users[0].user_id, assignedByName: 'Test Admin' });
const setStatus = (id, status) => db.txQuery('update aic.document_handovers set status = $2 where id = $1', [id, status]);
const workflow = (ids, actorId = users[0].user_id, notes) => ({ ids, actorId, actorName: 'Test Actor', notes });

// An unassigned entry (forced to sort oldest) followed by a new one for the same holder.
const reassigned = async () => {
  const [first] = await create(input(A));
  await sheet.unassignDocumentHandovers(workflow([first.id]));
  await db.txQuery('update aic.document_handovers set source_row = -1 where id = $1', [first.id]);
  await create(input(A, users[1]));
  return first.id;
};

run('handover-writes-postgres', [
  ['setup: two users', async () => {
    users = await db.dbQuery("select user_id, full_name from aic.users where coalesce(full_name, '') <> '' and user_id <> $1 order by source_row limit 2", [DOCUMENT_RECEIVE_AND_VERIFY_USER_ID]);
    assert.equal(users.length, 2);
  }],
  ['create adds one handed_over entry per input', inRolledBack(async () => {
    const created = await create(input(A), input(B));
    assert.deepEqual(created.map((c) => [c.documentNumber, c.status]), [[A, 'handed_over'], [B, 'handed_over']]);
    assert.equal((await rows(A)).length, 1);
    assert.equal((await rows(B))[0].technician_id, users[0].user_id);
  })],
  ['create refuses a batch containing a document that already has an entry', inRolledBack(async () => {
    await create(input(A));
    await assert.rejects(db.inTransaction(ACTOR, () => create(input(B), input(A))), new RegExp(A));
    assert.equal((await rows(A)).length, 1);
    assert.equal((await rows(B)).length, 0);
  })],
  ['an unassigned document can be assigned again, keeping its history', inRolledBack(async () => {
    const [first] = await create(input(A));
    await sheet.unassignDocumentHandovers(workflow([first.id]));
    await create(input(A, users[1]));
    assert.deepEqual((await rows(A)).map((r) => r.status), ['unassigned', 'handed_over']);
  })],
  ['a document whose only entry is unassigned gets a new live entry from a document save', inRolledBack(async () => {
    const [first] = await create(input(A));
    await sheet.unassignDocumentHandovers(workflow([first.id]));
    assert.equal((await automatic(A, users[1])).outcome, 'created');
    const all = await rows(A);
    assert.deepEqual(all.map((r) => r.status), ['unassigned', 'handed_over']);
    assert.equal(all.find((r) => r.id === first.id).technician_id, users[0].user_id, 'the unassigned history entry is untouched');
    assert.equal(all.find((r) => r.id !== first.id).technician_id, users[1].user_id);
  })],
  ['after a reassignment, document saves update the live entry, not the unassigned one', inRolledBack(async () => {
    const stale = await reassigned();
    assert.equal((await automatic(A, users[0])).outcome, 'updated');
    const source = { sheet: 'DeliveryReceipts', row: [] };
    assert.equal(await commitDocumentWithHandover(source, { ...input(A, users[1]), assignedBy: users[0].user_id, assignedByName: 'Test Admin' }), 'updated');
    const all = await rows(A);
    assert.equal(all.find((r) => r.id === stale).technician_id, users[0].user_id);
    assert.equal(all.find((r) => r.id !== stale).technician_id, users[1].user_id);
  })],
  ['after a reassignment, a scan reports the live returned entry', inRolledBack(async () => {
    const stale = await reassigned();
    const live = (await rows(A)).find((r) => r.id !== stale).id;
    await setStatus(live, 'returned');
    const actor = { userId: DOCUMENT_RECEIVE_AND_VERIFY_USER_ID, fullName: 'Verifier', role: 'admin' };
    assert.equal(await sheet.returnDocumentFromScan({ documentType: 'delivery_receipt', documentNumber: A, actor }), 'already_returned');
  })],
  ['automatic handover: created, unchanged for the same holder, updated for a new one', inRolledBack(async () => {
    assert.equal((await automatic(A, users[0])).outcome, 'created');
    assert.equal((await automatic(A, users[0])).outcome, 'unchanged');
    assert.equal((await automatic(A, users[1])).outcome, 'updated');
    assert.deepEqual((await rows(A)).map((r) => r.technician_id), [users[1].user_id]);
  })],
  ['automatic handover changes the holder of an entry received by After Sales', inRolledBack(async () => {
    const [entry] = await create(input(A));
    await setStatus(entry.id, 'received_by_after_sales');
    assert.equal((await automatic(A, users[1])).outcome, 'updated');
    assert.equal((await rows(A))[0].technician_id, users[1].user_id);
  })],
  ['automatic handover leaves a returned entry', inRolledBack(async () => {
    const [entry] = await create(input(A));
    await setStatus(entry.id, 'returned');
    assert.equal((await automatic(A, users[1])).outcome, 'already_returned');
    assert.equal((await rows(A))[0].technician_id, users[0].user_id);
  })],
  ['return applies only to handed_over entries and keeps notes when none are given', inRolledBack(async () => {
    const [a, b] = await create(input(A, users[0], { notes: 'original' }), input(B));
    await setStatus(b.id, 'unassigned');
    await sheet.returnDocumentHandovers({ ids: [a.id, b.id], returnedBy: users[1].user_id, returnedByName: 'Returner' });
    assert.deepEqual([(await rows(A))[0].status, (await rows(A))[0].returned_by, (await rows(A))[0].notes], ['returned', users[1].user_id, 'original']);
    assert.equal((await rows(B))[0].status, 'unassigned');
  })],
  ['receive, then verify, stamp their own audit', inRolledBack(async () => {
    const [a] = await create(input(A));
    await sheet.verifyDocumentHandovers(workflow([a.id], users[0].user_id));
    assert.equal((await rows(A))[0].status, 'handed_over', 'verify must not skip receipt for an ordinary admin');
    await sheet.receiveDocumentHandovers(workflow([a.id], users[1].user_id, 'at desk'));
    await sheet.verifyDocumentHandovers(workflow([a.id], users[0].user_id));
    const [row] = await rows(A);
    assert.deepEqual([row.status, row.received_by_after_sales, row.verified_by, row.notes], ['returned', users[1].user_id, users[0].user_id, 'at desk']);
  })],
  ['the receive-and-verify user verifies a handed_over entry and stamps both', inRolledBack(async () => {
    const [a] = await create(input(A));
    await sheet.verifyDocumentHandovers(workflow([a.id], DOCUMENT_RECEIVE_AND_VERIFY_USER_ID));
    const [row] = await rows(A);
    assert.deepEqual([row.status, row.received_by_after_sales, row.verified_by], ['returned', DOCUMENT_RECEIVE_AND_VERIFY_USER_ID, DOCUMENT_RECEIVE_AND_VERIFY_USER_ID]);
  })],
  ['unassign applies only to handed_over entries', inRolledBack(async () => {
    const [a, b] = await create(input(A), input(B));
    await setStatus(b.id, 'returned');
    await sheet.unassignDocumentHandovers(workflow([a.id, b.id], users[1].user_id));
    assert.deepEqual([(await rows(A))[0].status, (await rows(A))[0].unassigned_by], ['unassigned', users[1].user_id]);
    assert.equal((await rows(B))[0].status, 'returned');
  })],
  ['the batch route creates the entries once when a request is repeated', inRolledBack(async () => {
    const [admin] = await db.dbQuery("select user_id, username, full_name from aic.users where user_role_id = 1 and coalesce(full_name, '') <> '' order by source_row limit 1");
    cookieJar.set('aic_session', h.load('src/lib/auth/session.ts').createSessionToken({ userId: admin.user_id, username: admin.username, email: '', userRoleId: 1, departmentId: 0, positionId: 0, fullName: admin.full_name }));
    const route = h.load('src/app/api/document-handovers/batch/route.ts');
    const body = JSON.stringify({ handovers: [input(A)], requestId: require('node:crypto').randomUUID() });
    const send = async () => { const res = await route.POST(new Request('http://t/api/document-handovers/batch', { method: 'POST', body })); return [res.status, await res.json()]; };
    const first = await send();
    assert.equal(first[0], 201, JSON.stringify(first[1]));
    assert.deepEqual(await send(), first);
    assert.equal((await rows(A)).length, 1);
  })],
]).finally(closePool);
