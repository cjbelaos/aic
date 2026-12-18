/* eslint-disable @typescript-eslint/no-require-imports -- Isolated proxy/session harness. */
// Staging lock: SITE_BASIC_AUTH gates every request; ACCESS_ALLOWED_USER_IDS limits sessions and
// sign-in to listed users. Both must be no-ops when unset (production).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

function load(file, mocks = {}) {
  const fixture = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', output)((id) => (Object.hasOwn(mocks, id) ? mocks[id] : id.startsWith('@/') ? (require('./lib/sheets-mode-stubs.cjs').SHEETS_MODE_STUBS[id] ?? {}) : require(id)), fixture, fixture.exports);
  return fixture.exports;
}

class FakeResponse { constructor(body, init = {}) { this.status = init.status ?? 200; this.headers = new Headers(init.headers); } static next() { return new FakeResponse(null, { status: 200 }); } static json(body, init = {}) { return new FakeResponse(body, init); } static redirect() { return new FakeResponse(null, { status: 307 }); } }
const { proxy } = load('src/proxy.ts', { 'next/server': { NextResponse: FakeResponse } });
const request = (auth) => ({ method: 'GET', url: 'http://t/', nextUrl: new URL('http://t/'), cookies: { get: () => undefined }, headers: new Headers(auth ? { authorization: auth } : {}) });
const basic = (s) => `Basic ${Buffer.from(s).toString('base64')}`;

const accountingAccess = load('src/lib/auth/accountingAccess.ts');
const session = load('src/lib/auth/session.ts', { 'next/headers': { cookies: async () => ({}) }, '@/lib/auth/superAdmin': { isSuperAdmin: () => false }, '@/lib/auth/accountingAccess': accountingAccess });
const user = (userId) => ({ userId, username: userId, userRoleId: 2 });

function main() {
  delete process.env.SITE_BASIC_AUTH; delete process.env.ACCESS_ALLOWED_USER_IDS;
  assert.equal(proxy(request()).status, 200, 'no gate when SITE_BASIC_AUTH is unset');

  process.env.SITE_BASIC_AUTH = 'chris:s3cret-pass';
  const denied = proxy(request());
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get('www-authenticate'), /^Basic realm=/);
  assert.equal(proxy(request(basic('chris:wrong'))).status, 401);
  assert.equal(proxy(request(basic('chris:s3cret-pass-longer'))).status, 401);
  assert.equal(proxy(request('Bearer abc')).status, 401);
  assert.equal(proxy(request(basic('chris:s3cret-pass'))).status, 200);
  // Final review, Important 7: Vercel cron (Bearer CRON_SECRET) reaches only the side-effects runner.
  process.env.CRON_SECRET = 'cron-secret-value';
  const at = (path, auth, method = 'GET') => ({ ...request(auth), method, nextUrl: new URL(`http://t${path}`) });
  assert.equal(proxy(at('/api/jobs/side-effects', 'Bearer cron-secret-value')).status, 200, 'cron blocked by the gate');
  assert.equal(proxy(at('/api/jobs/side-effects', 'Bearer wrong')).status, 401);
  assert.equal(proxy(at('/api/jobs/mirror', 'Bearer cron-secret-value')).status, 200, 'mirror cron blocked by the gate');
  assert.equal(proxy(at('/api/jobs/mirror', 'Bearer wrong')).status, 401);
  assert.equal(proxy(at('/api/admin/mirror', 'Bearer cron-secret-value')).status, 401, 'cron secret opened the admin mirror API');
  assert.equal(proxy(at('/api/jobs/side-effects', 'Bearer cron-secret-value', 'POST')).status, 401, 'cron secret only opens the cron GET');
  assert.equal(proxy(at('/api/deliveries', 'Bearer cron-secret-value')).status, 401, 'cron secret opened another path');
  delete process.env.CRON_SECRET;
  assert.equal(proxy(at('/api/jobs/side-effects', 'Bearer ')).status, 401, 'empty secret must not match');
  delete process.env.SITE_BASIC_AUTH;

  // A view-only session is blocked on every API path, including ones whose last segment has a dot (main's matcher covered these).
  const gated = load('src/proxy.ts', { 'next/server': { NextResponse: FakeResponse }, '@/lib/auth/session': session, '@/lib/auth/accountingAccess': accountingAccess }).proxy;
  const viewOnly = session.createSessionToken({ userId: 'v1', username: 'v1', userRoleId: 3 });
  const asViewOnly = (path, method) => ({ method, url: `http://t${path}`, nextUrl: new URL(`http://t${path}`), cookies: { get: () => ({ value: viewOnly }) }, headers: new Headers() });
  assert.equal(gated(asViewOnly('/api/companies/x.png', 'DELETE')).status, 403, 'dotted API path must stay blocked for view-only');
  assert.equal(gated(asViewOnly('/api/service-invoices/12.5', 'PATCH')).status, 403);
  assert.equal(gated(asViewOnly('/_next/static/app.js', 'GET')).status, 200, 'assets stay open');
  assert.equal(gated(asViewOnly('/logo.png', 'GET')).status, 200);

  const tokenA = session.createSessionToken(user('user-a'));
  const tokenB = session.createSessionToken(user('user-b'));
  assert.equal(session.parseSessionToken(tokenB)?.userId, 'user-b', 'every user allowed when the list is unset');
  process.env.ACCESS_ALLOWED_USER_IDS = ' user-a , other ';
  assert.equal(session.isAccessAllowed('user-a'), true);
  assert.equal(session.isAccessAllowed('user-b'), false);
  assert.equal(session.parseSessionToken(tokenA)?.userId, 'user-a');
  assert.equal(session.parseSessionToken(tokenB), null, 'a copied account outside the list has no session');
  process.env.ACCESS_ALLOWED_USER_IDS = '  ';
  assert.equal(session.isAccessAllowed('user-b'), true, 'blank list means unrestricted');
  delete process.env.ACCESS_ALLOWED_USER_IDS;

  const login = fs.readFileSync('src/app/api/auth/login/route.ts', 'utf8');
  assert.ok(login.indexOf('isAccessAllowed(user.userId)') < login.indexOf('setSessionCookie({'), 'login refuses before issuing a cookie');
  const mobile = fs.readFileSync('src/app/api/mobile/login/route.ts', 'utf8');
  assert.ok(mobile.indexOf('isAccessAllowed(user.userId)') > 0 && mobile.indexOf('isAccessAllowed(user.userId)') < mobile.indexOf('signMobileToken({'), 'mobile login refuses before issuing a token');
  console.log('Restricted access regression tests passed.');
}
main();
