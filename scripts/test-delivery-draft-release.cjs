/* eslint-disable @typescript-eslint/no-require-imports -- Isolated route regression harness. */
// Contract releases the server records itself: finalizing a draft through Edit (PUT),
// and creating a DR (POST) when the browser sent no contract lines.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file, mocks = {}) {
  if (!fs.existsSync(file)) return {};
  const fixture = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', output)((id) => {
    if (Object.hasOwn(mocks, id)) return mocks[id];
    // Real pure helpers imported by relative path.
    if (id.startsWith('.')) return load(path.join(path.dirname(file), id), mocks);
    return id.startsWith('@/') ? (require('./lib/sheets-mode-stubs.cjs').SHEETS_MODE_STUBS[id] ?? {}) : require(id);
  }, fixture, fixture.exports);
  return fixture.exports;
}

const PLACEHOLDER = -1795356477;
const contract = { id: 'CTR-1', companyId: 'C1', agreementType: 'Contract', startDate: '2026-01-01', endDate: '2099-12-31', status: 'Active' };
const contractItem = { id: 'CTI-1', contractId: 'CTR-1', productId: 'P-1', productCode: 'FILTER', entitledQty: 1, frequency: 'Monthly', status: 'Active' };
const line = { productId: 'P-1', productCode: 'FILTER', description: 'Filter', quantity: 1, unit: 'pc' };

function setup({ stored = {}, releases = [], appendFails = false }) {
  const rows = [...releases];
  const draft = { drNumber: PLACEHOLDER, status: 'draft', companyId: 'C1', date: '2026-12-01', items: [line], preparedBy: 'Ana', comments: 'PMS', ...stored };
  const mocks = {
    '@/lib/auth/session': { requireAuthenticatedSession: async () => ({ userId: 'u1', userRoleId: 1, fullName: 'Ana' }) },
    '@/lib/deliveryReference': load('src/lib/deliveryReference.ts'),
    '@/lib/inventory/domain': load('src/lib/inventory/domain.ts'),
    '@/lib/deliverySources': { effectiveSourcesKey: () => '' },
    '@/lib/inventory/deductionSwitch': { DR_STOCK_DEDUCTION: false },
    '@/lib/inventory/drGuard': {
      activeWarehouseError: async () => null,
      inventoryErrorResponse: () => null,
      guardedDrWrite: async (_session, input, write) => {
        const decision = { status: input.requestedStatus, approval: {}, requestedStatus: '' };
        return { decision, result: await write(decision) };
      },
    },
    '@/lib/productSheets': { getProducts: async () => [] },
    '@/lib/deliverySheets': {
      processDeliveryReceipt: async (payload) => ({ ...payload, drNumber: 4300 }),
      getDeliveryReceipts: async () => [draft],
      updateDeliveryReceipt: async (drNumber, payload) => {
        const status = payload.status ?? draft.status;
        return { ...draft, ...payload, status, drNumber: drNumber <= 0 && status !== 'draft' ? 4200 : drNumber, items: payload.items ?? [] };
      },
    },
    '@/lib/contractSheets': { getContracts: async () => [contract] },
    '@/lib/contractItemSheets': { getContractItems: async () => [contractItem] },
    '@/lib/contractReleaseSheets': {
      getContractReleases: async () => rows,
      generateReleaseId: async () => 'REL-0010',
      appendContractReleases: async (added) => { if (!appendFails) rows.push(...added); },
    },
    '@/lib/serviceInvoiceSheets': { regenerateStoredServiceInvoicePdfsForDr: async () => {} },
    '@/lib/contractStatus': { ...load('src/lib/contractStatus.ts'), manilaToday: () => '2026-12-10' },
    '@/lib/utils/contractRelease.utils': load('src/lib/utils/contractRelease.utils.ts'),
  };
  mocks['@/lib/contractReleases/lines'] = load('src/lib/contractReleases/lines.ts', mocks);
  mocks['@/lib/contractReleases/record'] = load('src/lib/contractReleases/record.ts', mocks);
  return { mocks, rows, draft, added: () => rows.slice(releases.length) };
}

async function put({ body = {}, ...options }) {
  const { mocks, draft, added } = setup(options);
  const route = load('src/app/api/deliveries/[id]/route.ts', mocks);
  const response = await route.PUT(
    new Request('http://test/api', { method: 'PUT', body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: String(draft.drNumber) }) },
  );
  return { status: response.status, json: await response.json(), added: added() };
}

const newDr = { companyId: 'C1', date: '2026-12-02', preparedBy: 'Ana', deliveredBy: 'Ben', status: 'printed', items: [line], pdfFormat: 'html' };

async function post(body, options = {}) {
  const { mocks, added } = setup(options);
  const route = load('src/app/api/deliveries/route.ts', mocks);
  const response = await route.POST(new Request('http://test/api', { method: 'POST', body: JSON.stringify({ ...newDr, ...body }) }));
  return { status: response.status, json: await response.json(), added: added() };
}

async function main() {
  // Finalizing a draft records the release under the real DR number.
  let r = await put({ body: { status: 'printed', date: '2026-12-02', items: [line] } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.added.map((x) => [x.id, x.contractItemId, x.quantity, x.releaseDate, x.drNumber, x.releasedBy]), [['REL-0010', 'CTI-1', 1, '2026-12-02', 4200, 'Ana']]);
  assert.equal(r.json.contractReleaseError, undefined);

  // A status-only finalize uses the draft's saved lines.
  r = await put({ body: { status: 'printed' } });
  assert.equal(r.added.length, 1);

  // Still a draft, already final, Sales Order or no-charge, or already counted: nothing new.
  assert.equal((await put({ body: { status: 'draft', items: [line] } })).added.length, 0);
  assert.equal((await put({ stored: { drNumber: 4100, status: 'printed' }, body: { status: 'printed' } })).added.length, 0);
  assert.equal((await put({ stored: { noChargeReason: 'GIFT' }, body: { status: 'printed' } })).added.length, 0);
  assert.equal((await put({ stored: { drNumber: 4100 }, releases: [{ id: 'REL-0001', drNumber: 4100, status: 'Completed' }], body: { status: 'printed' } })).added.length, 0);
  // A product on no agreement, or a different customer, is not counted.
  assert.equal((await put({ body: { status: 'printed', items: [{ ...line, productId: 'P-9', productCode: 'OTHER' }] } })).added.length, 0);
  assert.equal((await put({ stored: { companyId: 'C2' }, body: { status: 'printed' } })).added.length, 0);

  // A failed release write is reported; the DR stays saved.
  r = await put({ body: { status: 'printed' }, appendFails: true });
  assert.equal(r.status, 200);
  assert.match(r.json.contractReleaseError, /not counted/);

  // Create: a browser that sent no contract lines (agreement not loaded) still counts.
  for (const contractLines of [undefined, []]) {
    r = await post({ contractLines });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual(r.added.map((x) => [x.contractItemId, x.quantity, x.drNumber]), [['CTI-1', 1, 4300]]);
    assert.equal(r.json.releasesRecorded, 1);
  }
  // Lines the browser did send are used as they are, never doubled.
  r = await post({ contractLines: [{ contractItemId: 'CTI-1', quantity: 1, deliveryLineIndex: 0 }] });
  assert.equal(r.added.length, 1);
  // Drafts, no-charge DRs and other customers still record nothing.
  assert.equal((await post({ status: 'draft' })).added.length, 0);
  assert.equal((await post({ referenceMode: 'NO_CHARGE', noChargeReason: 'GIFT' })).added.length, 0);
  assert.equal((await post({ companyId: 'C2' })).added.length, 0);

  // Advance: one DR line, two records, the second held at next month's start.
  const paid = ['2026-09-02', '2026-10-02', '2026-11-02'].map((releaseDate, i) =>
    ({ id: `REL-000${i}`, contractItemId: 'CTI-1', contractId: 'CTR-1', releaseDate, quantity: 1, status: 'Completed' }));
  const advance = { items: [{ ...line, quantity: 2 }], contractLines: [{ contractItemId: 'CTI-1', quantity: 1, advance: 1, deliveryLineIndex: 0 }] };
  r = await post(advance, { releases: paid });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual(r.added.map((x) => [x.releaseDate, x.quantity, x.drNumber]), [['2026-12-02', 1, 4300], ['2027-01-01', 1, 4300]]);
  assert.equal(r.json.releasesRecorded, 2);
  assert.equal(r.json.contractReleaseError, undefined);
  // Older months still owed: refused before any DR is written.
  r = await post(advance, { releases: paid.slice(0, 1) });
  assert.equal(r.status, 422, JSON.stringify(r.json));
  assert.match(r.json.error, /owed/);
  assert.equal(r.added.length, 0);

  console.log('Delivery contract release tests passed.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
