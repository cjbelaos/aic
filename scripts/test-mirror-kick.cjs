/* eslint-disable @typescript-eslint/no-require-imports -- Unit test with fakes: no database, no Google. */
// Realtime Sheets mirror (src/lib/mirror/kick.ts): saves are copied right after the response, not on the 10-minute schedule.
//   node scripts/test-mirror-kick.cjs
const assert = require('node:assert/strict');
const { createHarness, run } = require('./lib/ts-harness.cjs');

let scheduled = [];
let cycles = 0;
let skipFirst = 0;
let inWindow = false;
let outsideRequest = false;
const mocks = {
  'next/server': { after: (fn) => { if (outsideRequest) throw new Error('outside a request scope'); scheduled.push(fn); } },
  '@/lib/googleSheets': { inMirrorWindow: () => inWindow },
  '@/lib/mirror/worker': { runMirrorCycle: async () => { cycles++; return skipFirst-- > 0 ? { tabs: {}, skipped: true } : { tabs: {} }; } },
};
const { kickMirror } = createHarness(mocks).load('src/lib/mirror/kick.ts');
const drain = async () => { const jobs = scheduled; scheduled = []; await Promise.all(jobs.map((fn) => fn())); };
const reset = () => { scheduled = []; cycles = 0; skipFirst = 0; inWindow = false; outsideRequest = false; process.env.DATA_BACKEND = 'postgres'; process.env.MIRROR_SPREADSHEET_IDS = 'abc'; };

run('mirror-kick', [
  ['nothing is scheduled while the mirror is not configured (staging, tests, Sheets mode)', async () => {
    reset(); process.env.MIRROR_SPREADSHEET_IDS = ''; kickMirror();
    reset(); process.env.DATA_BACKEND = ''; kickMirror();
    assert.equal(scheduled.length, 0);
  }],
  ['the mirror itself never kicks itself', async () => { reset(); inWindow = true; kickMirror(); assert.equal(scheduled.length, 0); }],
  ['several saves in one moment share one cycle', async () => {
    reset(); kickMirror(); kickMirror(); kickMirror();
    assert.equal(scheduled.length, 1);
    await drain();
    assert.equal(cycles, 1);
  }],
  ['a save after the cycle started gets its own cycle', async () => {
    reset(); kickMirror(); await drain(); kickMirror();
    assert.equal(scheduled.length, 1);
    await drain();
    assert.equal(cycles, 2);
  }],
  ['a cycle that finds another one running tries again', async () => {
    reset(); skipFirst = 1; kickMirror(); await drain();
    assert.equal(cycles, 2);
  }],
  ['outside a request (a script) it does nothing and does not throw', async () => {
    reset(); outsideRequest = true; kickMirror(); assert.equal(scheduled.length, 0);
    outsideRequest = false; kickMirror(); // the failed attempt must not leave it stuck
    assert.equal(scheduled.length, 1);
  }],
]).then(() => process.exit(process.exitCode ?? 0));
