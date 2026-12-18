/* eslint-disable @typescript-eslint/no-require-imports -- Integration test against the staging database. */
// Mirror cron and admin routes (plan 2026-12-18-sheets-mirror Task 8). The Sheets side is an in-memory workbook.
//   node --env-file=.env.local scripts/test-mirror-routes.cjs
const assert = require('node:assert/strict');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');
const { createFakeSheets } = require('./lib/fake-sheets.cjs');

if (!usePostgresStaging()) { console.log('SKIP mirror-routes: no STAGING_APP_DATABASE_URL'); process.exit(0); }
process.env.GOOGLE_SHEET_ID_DATABASE = 'fake-database';
process.env.CRON_SECRET = 'cron-secret-for-test';
const base = createHarness();
const plan = base.load('src/lib/mirror/plan.ts');
const fake = createFakeSheets(plan);
const realWorker = base.load('src/lib/mirror/worker.ts');
const realReconcile = base.load('src/lib/mirror/reconcile.ts');
let who = null; // the signed-in user for the next request
const json = (body, init = {}) => new Response(JSON.stringify(body), { status: 200, ...init, headers: { 'content-type': 'application/json' } });
const mocks = {
  'next/server': { NextResponse: { json: (body, init) => json(body, init) }, NextRequest: class {} },
  '@/lib/auth/session': {
    requireAuthenticatedSession: async () => who ?? json({ error: 'Unauthorized' }, { status: 401 }),
    isAdminUser: (user) => user.userRoleId === 1,
  },
  // the routes use the real worker and reconcile, with the in-memory workbook as their Sheets
  '@/lib/mirror/worker': { runMirrorCycle: (options = {}) => realWorker.runMirrorCycle({ ...options, io: fake.io, tabs: options.tabs ?? ['Departments'] }) },
  '@/lib/mirror/reconcile': { reconcileTab: (tab) => realReconcile.reconcileTab(tab, fake.io), reconcileAll: () => realReconcile.reconcileTab('Departments', fake.io).then((r) => ({ Departments: r })) },
};
const h = createHarness(mocks);
const cron = h.load('src/app/api/jobs/mirror/route.ts');
const admin = h.load('src/app/api/admin/mirror/route.ts');
const { mirrorTabs } = h.load('src/lib/mirror/registry.ts');
const db = h.load('src/lib/db/postgres.ts');
const { renderAll } = h.load('src/lib/mirror/render.ts');
const { SHEET_COLUMNS } = h.load('src/lib/db/sheetColumns.generated.ts');

const req = (auth, body) => ({ headers: new Headers(auth ? { authorization: auth } : {}), json: async () => body });
const call = async (fn, ...args) => { const r = await fn(...args); return { status: r.status, body: await r.json() }; };

(async () => {
  const all = await renderAll('Departments');
  fake.seed('fake-database', 'Departments', [SHEET_COLUMNS.Departments.headers, ...all.map((r) => r.values)]);
  await run('mirror-routes', [
    ['the cron route refuses a call without the secret', async () => {
      assert.equal((await call(cron.GET, req())).status, 401);
      assert.equal((await call(cron.GET, req('Bearer wrong'))).status, 401);
      delete process.env.CRON_SECRET;
      assert.equal((await call(cron.GET, req('Bearer '))).status, 401);
      process.env.CRON_SECRET = 'cron-secret-for-test';
    }],
    ['the cron route runs a cycle with the secret', async () => {
      const r = await call(cron.GET, req('Bearer cron-secret-for-test'));
      assert.equal(r.status, 200);
      assert.ok(r.body.cycle && typeof r.body.cycle.tabs === 'object');
    }],
    ['the admin page API refuses a signed-out caller and a non-admin', async () => {
      who = null;
      assert.equal((await call(admin.GET)).status, 401);
      who = { userId: 'u2', userRoleId: 2 };
      assert.equal((await call(admin.GET)).status, 403);
      assert.equal((await call(admin.POST, req(null, { action: 'run' }))).status, 403);
    }],
    ['an admin sees every mirrored tab with a numeric waiting count, and the tracker queues', async () => {
      who = { userId: 'u1', userRoleId: 1 };
      const r = await call(admin.GET);
      assert.equal(r.status, 200);
      const names = r.body.tabs.map((t) => t.tab);
      for (const { tab } of mirrorTabs()) assert.ok(names.includes(tab), `${tab} is listed`);
      assert.ok(names.includes('Tracker:SalesOrders'));
      assert.ok(r.body.tabs.every((t) => Number.isInteger(t.pending) && 'lastSyncAt' in t && 'lastError' in t && 'lastReconcileAt' in t && 'lastReconcile' in t));
    }],
    ['POST run returns a cycle report and POST reconcile one tab returns its result', async () => {
      who = { userId: 'u1', userRoleId: 1 };
      const run1 = await call(admin.POST, req(null, { action: 'run' }));
      assert.equal(run1.status, 200);
      assert.ok(typeof run1.body.tabs === 'object');
      await db.inTransaction('test:mirror-routes', () => db.txQuery("delete from aic.mirror_rows where tab = 'Departments'"));
      const rec = await call(admin.POST, req(null, { action: 'reconcile', tab: 'Departments' }));
      assert.equal(rec.status, 200);
      assert.equal(rec.body.Departments.compared, all.length);
      assert.equal(rec.body.Departments.fixed, true);
    }],
    ['a bad action or an unknown tab is a 400', async () => {
      who = { userId: 'u1', userRoleId: 1 };
      assert.equal((await call(admin.POST, req(null, { action: 'explode' }))).status, 400);
      assert.equal((await call(admin.POST, req(null, { action: 'run', tab: 'NoSuchTab' }))).status, 400);
      assert.equal((await call(admin.POST, req(null, { action: 'reconcile', tab: 'Tracker:SalesOrders' }))).status, 400);
    }],
  ]).finally(async () => {
    await db.inTransaction('test:mirror-routes', async () => {
      for (const t of ['aic.mirror_rows', 'aic.mirror_dirty', 'aic.mirror_state']) await db.txQuery(`delete from ${t} where tab = 'Departments'`);
    });
    await closePool();
  });
})();
