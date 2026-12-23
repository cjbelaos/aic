/* eslint-disable @typescript-eslint/no-require-imports -- Isolated regression harness. */
// The owner of an auto-approved liquidation can reopen it to edit; any other
// approval, or one with a recorded cash return, stays locked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
function load(file) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', code)(require, mod, mod.exports);
  return mod.exports;
}
const { getReopenSelfApprovedBlockReason: reason } = load('src/types/liquidation.ts');
const own = { status: 'APPROVED', userId: 'owner', approvedByUserId: 'owner' };
assert.equal(reason(own), null);
assert.equal(reason({ ...own, status: 'approved' }), null);
assert.match(reason({ ...own, status: 'SUBMITTED' }), /Only an approved/);
assert.match(reason({ ...own, status: 'SAVED' }), /Only an approved/);
assert.match(reason({ ...own, approvedByUserId: 'manager' }), /auto-approved/);
assert.match(reason({ ...own, approvedByUserId: undefined }), /auto-approved/);
assert.match(reason({ status: 'APPROVED', userId: '', approvedByUserId: '' }), /auto-approved/);
assert.match(reason({ ...own, returnDate: '2026-12-24' }), /cash return/);
assert.match(reason({ ...own, returnUpdatedAt: '2026-12-24T00:00:00Z' }), /cash return/);

const lib = fs.readFileSync('src/lib/liquidationSheets.ts', 'utf8');
assert.match(lib, /export async function reopenSelfApprovedLiquidation/);
assert.match(lib, /for update/, 'The reopen reads the row under a lock');
const route = fs.readFileSync('src/app/api/liquidations/route.ts', 'utf8');
assert.match(route, /action === "reopen-self-approved"[\s\S]*reopenSelfApprovedLiquidation\(liquidationId, session\.userId\)/, 'The route passes the signed-in user, never a body field');
console.log('Liquidation reopen tests passed.');
