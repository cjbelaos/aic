/* eslint-disable @typescript-eslint/no-require-imports -- Database integration test (TEST_DATABASE_URL). */
// Owners reopen their own auto-approved FTI and liquidation; other approvals,
// other users, linked liquidations and recorded returns stay locked.
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Set TEST_DATABASE_URL to a disposable database.');
const harness = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = harness.load('src/lib/db/postgres.ts');
const fti = harness.load('src/lib/ftiSheets.ts');
const liquidations = harness.load('src/lib/liquidationSheets.ts');
const actor = 'test:self-reopen';
const tag = `T${Date.now()}`;
const U = { owner: `${tag}-owner`, manager: `${tag}-manager`, stranger: `${tag}-stranger` };
const asOwner = work => db.inTransaction(actor, work);
const ids = { own: `${tag}-OWN`, mgr: `${tag}-MGR`, linked: `${tag}-LNK` };

async function seed() {
  await db.inTransaction(actor, async () => {
    for (const id of [U.owner, U.manager, U.stranger]) {
      await db.txQuery("insert into aic.users (user_id, username, full_name) values ($1, $2, $2)", [id, id]);
    }
    for (const [no, approver] of [[ids.own, U.owner], [ids.mgr, U.manager], [ids.linked, U.owner]]) {
      await db.txQuery(
        `insert into aic.fti_requests (control_no, user_id, status, approved_by_user_id, approved_by_name, approved_date)
         values ($1, $3, 'APPROVED', $2, 'Name', now())`, [no, approver, U.owner]);
    }
    const liq = [[`${tag}-L-OWN`, null, U.owner, null], [`${tag}-L-MGR`, null, U.manager, null],
      [`${tag}-L-RET`, null, U.owner, '2026-12-24'], [`${tag}-L-LNK`, ids.linked, U.owner, null]];
    for (const [id, controlNo, approver, returnDate] of liq) {
      await db.txQuery(
        `insert into aic.liquidations (liquidation_id, control_no, user_id, status, approved_by_user_id, approved_by_name, approved_date, return_date)
         values ($1, $2, $5, 'APPROVED', $3, 'Name', now(), $4)`, [id, controlNo, approver, returnDate, U.owner]);
    }
  });
}
const fRow = no => db.dbQuery('select status, approved_by_user_id, approval_comment from aic.fti_requests where control_no = $1', [no]).then(r => r[0]);
const lRow = id => db.dbQuery('select status, approved_by_user_id from aic.liquidations where liquidation_id = $1', [id]).then(r => r[0]);

run('self-reopen-postgres', [
  ['seed', seed],
  ['owner reopens own auto-approved FTI without a comment', async () => {
    await asOwner(() => fti.returnApprovedFTIRequest(ids.own, '', { selfReopenBy: U.owner }));
    const row = await fRow(ids.own);
    assert.equal(row.status, 'REQUESTED_FOR_CHANGE');
    assert.equal(row.approved_by_user_id, null);
    assert.equal(row.approval_comment, null);
  }],
  ['an FTI approved by someone else stays locked for the owner', async () => {
    await assert.rejects(asOwner(() => fti.returnApprovedFTIRequest(ids.mgr, '', { selfReopenBy: U.owner })), /auto-approved/);
    assert.equal((await fRow(ids.mgr)).status, 'APPROVED');
  }],
  ['another user cannot use the self reopen', async () => {
    await asOwner(() => db.txQuery("update aic.fti_requests set status = 'APPROVED', approved_by_user_id = $2 where control_no = $1", [ids.own, U.owner]));
    await assert.rejects(asOwner(() => fti.returnApprovedFTIRequest(ids.own, '', { selfReopenBy: U.stranger })), /auto-approved/);
    assert.equal((await fRow(ids.own)).status, 'APPROVED');
  }],
  ['a linked liquidation still blocks the FTI reopen', async () => {
    await assert.rejects(asOwner(() => fti.returnApprovedFTIRequest(ids.linked, '', { selfReopenBy: U.owner })), /expense liquidation/);
  }],
  ['the approver return still needs a comment', async () => {
    await assert.rejects(asOwner(() => fti.returnApprovedFTIRequest(ids.mgr, '  ')), /comment/);
  }],
  ['owner reopens own auto-approved liquidation', async () => {
    await liquidations.reopenSelfApprovedLiquidation(`${tag}-L-OWN`, U.owner);
    const row = await lRow(`${tag}-L-OWN`);
    assert.equal(row.status, 'SAVED');
    assert.equal(row.approved_by_user_id, null);
  }],
  ['liquidation locks hold', async () => {
    await assert.rejects(liquidations.reopenSelfApprovedLiquidation(`${tag}-L-MGR`, U.owner), /auto-approved/);
    await assert.rejects(liquidations.reopenSelfApprovedLiquidation(`${tag}-L-RET`, U.owner), /cash return/);
    await assert.rejects(liquidations.reopenSelfApprovedLiquidation(`${tag}-L-LNK`, U.stranger), /your own/);
    await assert.rejects(liquidations.reopenSelfApprovedLiquidation(`${tag}-L-OWN`, U.owner), /Only an approved/);
    assert.equal((await lRow(`${tag}-L-MGR`)).status, 'APPROVED');
  }],
  ['cleanup', async () => {
    await db.inTransaction(actor, async () => {
      await db.txQuery('delete from aic.liquidations where liquidation_id like $1', [`${tag}-%`]);
      await db.txQuery('delete from aic.fti_requests where control_no like $1', [`${tag}-%`]);
      await db.txQuery('delete from aic.users where user_id like $1', [`${tag}-%`]);
    });
  }],
]).finally(closePool);
