/* eslint-disable @typescript-eslint/no-require-imports -- Isolated route regression harness. */
// Returning an approved FTI to its requester: who may do it, when, and the
// messages both the route and the approval screen show.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
function load(file, mocks = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', code)(id => id in mocks ? mocks[id] : require(id), mod, mod.exports);
  return mod.exports;
}
(async () => {
  const types = load('src/types/fti.ts');
  const reason = types.getReturnApprovedBlockReason;

  // Shared rules.
  assert.equal(reason({ status: 'approved', hasLiquidation: false, comment: 'Fix km' }), null);
  assert.match(reason({ status: 'SENT', hasLiquidation: false, comment: 'x' }), /Only an approved FTI/);
  assert.match(reason({ status: 'REQUESTED_FOR_CHANGE', hasLiquidation: false }), /Only an approved FTI/);
  assert.match(reason({ status: 'APPROVED', hasLiquidation: true, comment: 'x' }), /expense liquidation/);
  assert.match(reason({ status: 'APPROVED', hasLiquidation: false, comment: '   ' }), /enter a comment/);
  assert.match(reason({ status: 'APPROVED', hasLiquidation: false, comment: 'a'.repeat(types.FTI_RETURN_COMMENT_MAX + 1) }), /under/);
  assert.equal(reason({ status: 'APPROVED', hasLiquidation: false }), null, 'Screen check works before a comment is typed');

  class FTIReturnBlockedError extends Error {}
  let status = 'APPROVED';
  let session = { userId: 'approver', userRoleId: 2 };
  let blockWith = null;
  let approvedByUserId;
  const calls = [];
  const route = load('src/app/api/fti/requests/[controlNo]/route.ts', {
    'next/server': { ...require('next/server'), after: () => {} },
    '@/lib/ftiWriteLock': { withFTIWriteLock: async work => work(), FTIWriteConflict: class extends Error {} },
    '@/lib/ftiPdfJobs': { processFTIPdfJobs: async () => ({}) },
    '@/lib/userSheets': { getUserById: async () => ({ fullName: 'Approver' }) },
    '@/types/fti': types,
    '@/lib/auth/session': { getSession: async () => session },
    '@/lib/userApproverSheets': { getUserApprovers: async () => [{ requesterUserId: 'owner', approverUserId: 'approver' }] },
    '@/lib/ftiSheets': {
      getFTIRequestFull: async () => ({ controlNo: 'CTRL-test', userId: 'owner', status, approvedByUserId, revision: 'current' }),
      updateFTIRequestStatus: async () => calls.push('status'),
      saveFullFTIRequest: async () => calls.push('details'),
      deleteFTIRequest: async () => calls.push('delete'),
      withdrawFTIRequest: async () => calls.push('withdraw'),
      updateFTIApproval: async () => calls.push('approval'),
      returnApprovedFTIRequest: async (controlNo, comment, options) => {
        if (blockWith) throw new FTIReturnBlockedError(blockWith);
        calls.push(options ? ['reopen', controlNo, comment, options.selfReopenBy] : ['return', controlNo, comment]);
      },
      FTIApproverRequiredError: class extends Error {},
      FTIReturnBlockedError,
    },
  });
  const context = { params: Promise.resolve({ controlNo: 'CTRL-test' }) };
  const patch = async body => {
    const res = await route.PATCH({ json: async () => body }, context);
    return { status: res.status, body: await res.json() };
  };
  const ret = comment => patch({ action: 'return_approved', comment });

  // The assigned approver returns it with a comment.
  let res = await ret('Wrong toll fee');
  assert.equal(res.status, 200);
  assert.deepEqual(calls.at(-1), ['return', 'CTRL-test', 'Wrong toll fee']);

  // Comment is required.
  calls.length = 0;
  res = await ret('  ');
  assert.equal(res.status, 400);
  assert.match(res.body.error, /comment/);
  res = await patch({ action: 'return_approved' });
  assert.equal(res.status, 400);

  // Only approved FTIs.
  for (status of ['DRAFT', 'SENT', 'SUBMITTED', 'REQUESTED_FOR_CHANGE', 'REJECTED']) {
    res = await ret('x');
    assert.equal(res.status, 400, `${status} must not be returnable`);
  }
  status = 'APPROVED';

  // Requester, strangers and plain users can't; admins can.
  session = { userId: 'owner', userRoleId: 2 };
  assert.equal((await ret('x')).status, 403, 'Requester cannot return their own approved FTI');
  session = { userId: 'stranger', userRoleId: 2 };
  assert.equal((await ret('x')).status, 403);
  assert.deepEqual(calls, [], 'Refused returns must not reach a write');
  session = { userId: 'boss', userRoleId: 1 };
  assert.equal((await ret('Admin return')).status, 200);
  assert.deepEqual(calls.at(-1), ['return', 'CTRL-test', 'Admin return']);

  // A liquidation (checked under the lock) blocks it with a clear message.
  session = { userId: 'approver', userRoleId: 2 };
  blockWith = types.getReturnApprovedBlockReason({ status: 'APPROVED', hasLiquidation: true });
  res = await ret('x');
  assert.equal(res.status, 409);
  assert.match(res.body.error, /expense liquidation/);
  blockWith = null;

  // An FTI the requester's own setting auto-approved: the requester may
  // reopen it to edit, with no comment; nobody else gets that shortcut.
  assert.equal(types.isSelfApprovedFTI({ status: 'approved', userId: 'owner', approvedByUserId: 'owner' }), true);
  assert.equal(types.isSelfApprovedFTI({ status: 'APPROVED', userId: 'owner', approvedByUserId: 'approver' }), false);
  assert.equal(types.isSelfApprovedFTI({ status: 'SENT', userId: 'owner', approvedByUserId: 'owner' }), false);
  assert.equal(types.isSelfApprovedFTI({ status: 'APPROVED', userId: '', approvedByUserId: '' }), false);
  approvedByUserId = 'owner';
  session = { userId: 'owner', userRoleId: 2 };
  calls.length = 0;
  res = await patch({ action: 'return_approved' });
  assert.equal(res.status, 200, 'Requester reopens their own auto-approved FTI');
  assert.deepEqual(calls.at(-1), ['reopen', 'CTRL-test', '', 'owner']);
  blockWith = types.getReturnApprovedBlockReason({ status: 'APPROVED', hasLiquidation: true });
  res = await patch({ action: 'return_approved' });
  assert.equal(res.status, 409, 'A liquidation still blocks the reopen');
  blockWith = null;
  session = { userId: 'stranger', userRoleId: 2 };
  assert.equal((await ret('x')).status, 403, 'Strangers still cannot touch an auto-approved FTI');
  approvedByUserId = 'approver';
  session = { userId: 'owner', userRoleId: 2 };
  assert.equal((await patch({ action: 'return_approved' })).status, 403, 'An approver-approved FTI stays locked for its requester');
  approvedByUserId = undefined;
  session = { userId: 'approver', userRoleId: 2 };

  // The ordinary approval actions still refuse an approved FTI.
  assert.equal((await patch({ action: 'request_change', comment: 'x' })).status, 400);

  // The library function exists, is locked, and checks liquidations.
  const lib = fs.readFileSync('src/lib/ftiSheets.ts', 'utf8');
  assert.match(lib, /export const returnApprovedFTIRequest = ftiMutation\(returnApprovedFTIRequestUnlocked\)/);
  assert.match(lib, /not exists \(select 1 from aic\.liquidations l where l\.control_no = \$1\)/);
  assert.match(lib, /\$3 = '' or \(user_id = \$3 and approved_by_user_id = user_id\)/, 'Self reopen is checked in the same statement');

  console.log('FTI return-approved tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
