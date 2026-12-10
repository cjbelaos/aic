/* eslint-disable @typescript-eslint/no-require-imports -- Isolated route regression harness. */
// A draft DR records no contract release. Finalizing it through Edit (PUT) must.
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
    return id.startsWith('@/') ? {} : require(id);
  }, fixture, fixture.exports);
  return fixture.exports;
}

const PLACEHOLDER = -1795356477;
const contract = { id: 'CTR-1', companyId: 'C1', agreementType: 'Contract', startDate: '2026-01-01', endDate: '2099-12-31', status: 'Active' };
const contractItem = { id: 'CTI-1', contractId: 'CTR-1', productId: 'P-1', productCode: 'FILTER', entitledQty: 1, frequency: 'Monthly', status: 'Active' };
const line = { productId: 'P-1', productCode: 'FILTER', description: 'Filter', quantity: 1, unit: 'pc' };

async function put({ stored = {}, body = {}, releases = [], appendFails = false }) {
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
    '@/lib/deliverySheets': {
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
    '@/lib/contractStatus': load('src/lib/contractStatus.ts'),
    '@/lib/utils/contractRelease.utils': load('src/lib/utils/contractRelease.utils.ts'),
  };
  mocks['@/lib/contractReleases/lines'] = load('src/lib/contractReleases/lines.ts', mocks);
  mocks['@/lib/contractReleases/record'] = load('src/lib/contractReleases/record.ts', mocks);
  const route = load('src/app/api/deliveries/[id]/route.ts', mocks);
  const response = await route.PUT(
    new Request('http://test/api', { method: 'PUT', body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: String(draft.drNumber) }) },
  );
  return { status: response.status, json: await response.json(), added: rows.slice(releases.length) };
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

  console.log('Delivery draft contract release tests passed.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
