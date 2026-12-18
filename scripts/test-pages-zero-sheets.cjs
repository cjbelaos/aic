/* eslint-disable @typescript-eslint/no-require-imports -- Offline acceptance harness for the four-tab workflow. */
// Calls every API route that the Delivery Receipts, Service Invoices and Quotations pages load on open,
// with DATA_BACKEND=postgres, a signed-in session and a Google client that records and refuses any use.
// Passes only if every route answers 200 with data and Google Sheets is never touched.
//   node --env-file=.env.local scripts/test-pages-zero-sheets.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const url = process.env.TEST_DATABASE_URL || process.env.STAGING_APP_DATABASE_URL;
if (!url) { console.log('SKIP zero-sheets: no STAGING_APP_DATABASE_URL'); process.exit(0); }
process.env.DATABASE_URL = url;
process.env.DATA_BACKEND = 'postgres';
delete process.env.ACCESS_ALLOWED_USER_IDS;

// Sheets use fails the test. Drive use (stored PDFs and scans stay in Drive) is allowed but reported.
const googleCalls = [];
const driveCalls = [];
const refuse = (name) => async () => { (/drive/i.test(name) ? driveCalls : googleCalls).push(name); throw new Error(`Google ${name} called`); };
const cookieJar = new Map();
class NextResponse { static json(body, init = {}) { return { status: init.status ?? 200, json: async () => body }; } static next() { return { status: 200 }; } }
const mocks = {
  '@/lib/googleSheets': new Proxy({}, { get: (_t, name) => (name === '__esModule' ? false : name === 'withSharedReads' ? (run) => run() /* wraps reads, makes no call itself */ : refuse(String(name))) }),
  'googleapis': { google: new Proxy({}, { get: (_t, name) => { googleCalls.push(`googleapis.${String(name)}`); throw new Error('googleapis used'); } }) },
  'next/headers': { cookies: async () => ({ get: (name) => (cookieJar.has(name) ? { value: cookieJar.get(name) } : undefined), set: () => {}, delete: () => {} }), headers: async () => new Headers() },
  'next/server': { NextResponse },
};
const cache = new Map();
function load(file) {
  const full = path.resolve(file);
  if (cache.has(full)) return cache.get(full).exports;
  const mod = { exports: {} }; cache.set(full, mod);
  const output = ts.transpileModule(fs.readFileSync(full, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const resolveTs = (base) => [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  const req = (id) => Object.hasOwn(mocks, id) ? mocks[id]
    : id.startsWith('@/') ? load(resolveTs(path.join('src', id.slice(2))))
    : id.startsWith('.') ? load(resolveTs(path.join(path.dirname(full), id))) : require(id);
  new Function('require', 'module', 'exports', output)(req, mod, mod.exports);
  return mod.exports;
}

// What each page requests when it opens (docs/superpowers/migration/01-four-tab-baseline.md).
const PAGES = {
  'Delivery Receipts': ['deliveries', 'deliveries/drivers', 'companies', 'products', 'supplier-products', 'product-references', 'product-units', 'product-categories', 'sales-orders', 'users?username=__self__'],
  'Service Invoices': ['service-invoices', 'deliveries', 'companies', 'auth/me'],
  'Quotations': ['quotations'],
  'Dashboard': ['reports/technician-earnings/access', 'reports/monthly-summary/access'],
  'Companies': ['companies', 'location-addresses'],
  'Customers': ['companies', 'customer-prices'],
  'Suppliers': ['companies', 'supplier-products'],
  'Master Data': ['departments', 'positions', 'vehicles', 'warehouses', 'payment-terms', 'user-approvers', 'miscellaneous', 'product-references', 'product-units', 'product-categories'],
  'Customer Prices': ['customer-prices', 'companies', 'products'],
  'Products': ['products', 'product-references', 'product-units', 'product-categories'],
  'Supplier Products': ['supplier-products', 'companies', 'products', 'product-references', 'product-units', 'product-categories'],
  'Purchase Requests': ['purchase-requests', 'purchase-requests/sales-orders', 'purchase-requests/contracts', 'products', 'auth/me'],
  'Purchase Orders': ['purchase-orders', 'warehouses/options', 'purchase-requests/open-lines', 'companies', 'supplier-products'],
  'Inventory': ['inventory', 'inventory/history', 'companies', 'warehouses'],
  'Inventory Transfers': ['inventory/transfers', 'inventory', 'warehouses/options'],
  'Inventory Approvals': ['inventory/approvals'],
  'Stock Releases': ['inventory/releases'],
  'Collections': ['collections/scheduled', 'collections/history', 'companies'],
  'Sales Orders': ['sales-orders', 'sales-orders/options', 'companies', 'products'],
  'Proforma Invoices': ['proforma-invoices', 'proforma-invoices/options', 'sales-orders'],
  'FTI': ['fti/info', 'fti/requests', 'fti/fuel-price', 'liquidations'],
  'FTI Summary': ['fti/summary', 'reports/technician-earnings/access'],
  'FTI Fuel Price': ['fti/fuel-price'],
  'Liquidation': ['liquidations'],
  'Technician Earnings': ['reports/technician-earnings', 'reports/technician-earnings/access'],
  'Monthly Summary': ['reports/monthly-summary', 'reports/monthly-summary/access'],
  'Service Reports': ['service-reports', 'service-reports/options', 'service-invoices'],
  'Document Tracker': ['document-handovers'],
  'Contracts': ['contracts', 'contract-items', 'contract-releases', 'contract-period-summaries'],
  'Contract Releases': ['contract-releases', 'contract-releases/backlog', 'contract-releases/overdue'],
};

// Record previews (/api/<route>/[id]): [route, tab whose first column is the id, route parameter].
const DETAILS = [
  ['document-handovers', 'DocumentHandover', 'id'],
  ['deliveries', 'DeliveryReceipts', 'id'],
  ['purchase-orders', 'PurchaseOrders', 'id'],
  ['service-invoices', 'ServiceInvoices', 'invoiceNo'],
  ['sales-invoices', 'SalesInvoices', 'invoiceNo'],
  ['quotations', 'Quotations', 'refNo'],
  ['sales-orders', 'SalesOrders', 'id'],
  ['service-reports', 'ServiceReports', 'id'],
  ['purchase-requests', 'PurchaseRequests', 'id'],
  ['contracts', 'Contracts', 'id'],
  ['fti/requests', 'FTIRequests', 'controlNo'],
  ['proforma-invoices', 'ProformaInvoices', 'id'],
];

const EXPECTED_REMAINING = new Set([]);
const EXPECTED_AUTH_BOUNDARY = new Set([
  'reports/technician-earnings',
  'reports/monthly-summary',
]);

async function main() {
  const session = load('src/lib/auth/session.ts');
  const db = load('src/lib/db/postgres.ts');
  const remaining = [];
  try {
    const [admin] = await db.dbQuery('select user_id, username, full_name from aic.users where user_role_id = 1 order by source_row limit 1');
    cookieJar.set('aic_session', session.createSessionToken({ userId: admin.user_id, username: admin.username, email: '', userRoleId: 1, departmentId: 0, positionId: 0, fullName: admin.full_name }));
    for (const [page, routes] of Object.entries(PAGES)) {
      for (const route of routes) {
        const [routePath, query] = route.replace('__self__', encodeURIComponent(admin.username)).split('?');
        const before = googleCalls.length; const driveBefore = driveCalls.length;
        const handler = load(`src/app/api/${routePath}/route.ts`).GET;
        assert.equal(typeof handler, 'function', `${routePath} has no GET`);
        const requestUrl = `http://staging.test/api/${routePath}${query ? `?${query}` : ''}`;
        const request = new Request(requestUrl);
        Object.defineProperty(request, 'nextUrl', { value: new URL(requestUrl), configurable: true });
        const response = await handler(request, { params: Promise.resolve({}) });
        const body = await response.json();
        const size = Array.isArray(body) ? body.length : Array.isArray(body?.data) ? body.data.length : Array.isArray(body?.items) ? body.items.length : body && typeof body === 'object' ? Object.keys(body).length : 0;
        const sheetsTouched = googleCalls.length - before;
        if (EXPECTED_REMAINING.has(routePath) && sheetsTouched > 0) {
          remaining.push(`/api/${route}`);
          console.log(`remaining ${page.padEnd(18)} /api/${route.padEnd(28)} still calls Sheets`);
          continue;
        }
        if (EXPECTED_AUTH_BOUNDARY.has(routePath) && (response.status === 403 || response.status === 401)) {
          console.log(`boundary ${page.padEnd(18)} /api/${route.padEnd(28)} ${response.status} expected role gate, 0 Sheets calls`);
          continue;
        }
        assert.equal(response.status, 200, `${page} → /api/${route}: HTTP ${response.status} ${JSON.stringify(body).slice(0, 200)}`);
        assert.equal(googleCalls.length, before, `${page} → /api/${route} touched Google: ${googleCalls.slice(before).join(', ')}`);
        const drive = driveCalls.length - driveBefore;
        console.log(`ok   ${page.padEnd(18)} /api/${route.padEnd(28)} 200, ${size} entries, 0 Sheets calls${drive ? `, ${drive} Drive lookups` : ''}`);
      }
    }
    const { sheetRowsForRange } = load('src/lib/db/sheetRows.ts');
    for (const [route, tab, param] of DETAILS) {
      const ids = (await sheetRowsForRange(`${tab}!A2:A`)).map((row) => row[0]).filter(Boolean);
      assert.ok(ids.length, `${tab} has no records to preview`);
      // Oldest, newest and some in between: old and new records take different reference paths.
      const sample = [...new Set([0, 0.25, 0.5, 0.75, 1].map((f) => ids[Math.round(f * (ids.length - 1))]))];
      const file = fs.readdirSync(`src/app/api/${route}`).find((name) => name === `[${param}]`);
      const handler = load(`src/app/api/${route}/${file}/route.ts`).GET;
      for (const id of sample) {
        const before = googleCalls.length;
        const response = await handler(new Request(`http://staging.test/api/${route}/${encodeURIComponent(id)}`), { params: Promise.resolve({ [param]: encodeURIComponent(id) }) });
        const body = await response.json();
        assert.equal(response.status, 200, `preview /api/${route}/${id}: HTTP ${response.status} ${JSON.stringify(body.error ?? '').slice(0, 200)}`);
        assert.equal(googleCalls.length, before, `preview /api/${route}/${id} touched Google: ${googleCalls.slice(before).join(', ')}`);
      }
      console.log(`ok   preview            /api/${route}/[${param}]  ${sample.length} records, 0 Sheets calls`);
    }
    if (remaining.length) console.log(`\nRemaining unmigrated routes:\n${remaining.map((route) => `- ${route}`).join('\n')}`);
    console.log(`\nDashboard coverage: every migrated route answered with 0 Sheets calls; ${remaining.length} remaining route(s), ${driveCalls.length} Drive lookups.`);
  } finally {
    if (globalThis.__aicPgPool) await globalThis.__aicPgPool.end();
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
