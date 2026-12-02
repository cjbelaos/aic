/* eslint-disable @typescript-eslint/no-require-imports */
// Stock release service, with every I/O module held in memory. The rules under
// test (permissions, balances, views) are the real compiled modules, so run
// after the inventory tsc step (npm run test:inventory).
const assert = require('node:assert/strict');
const { load } = require('./test-fti-recalculation.cjs');
const domain = require('../tmp/inventory-tests/out/src/lib/inventory/domain.js');
const report = require('../tmp/inventory-tests/out/src/lib/inventory/releaseReport.js');

const TODAY = domain.manilaToday();

function world() {
  const db = { movements: [], releases: [], failAppend: false, failStatus: false };
  db.movements.push({ movementId: 'MOV-1', date: '2026-12-01', warehouseId: 'W1', productId: 'P1', qty: 20, type: 'OPENING', sourceType: 'ENTRY', sourceId: '', referenceNo: '', note: '', status: 'active', createdBy: 'U1', createdAt: '' });
  const tracked = new Set(['P1', 'P2']);
  const loadBalances = async () => ({
    tracked,
    balances: domain.computeBalances({ movements: db.movements, drLines: [], safety: [{ warehouseId: 'W1', productId: 'P1', qty: 5 }], trackedProductIds: tracked }),
  });
  class Coded extends Error { constructor(message, status) { super(message); this.status = status; } }
  class Blocked extends Error { constructor(message, check) { super(message); this.status = 409; this.check = check; } }
  class Invalid extends Coded { constructor(message) { super(message, 422); } }
  let chain = Promise.resolve();
  const mocks = {
    '@/lib/inventory/domain': domain,
    '@/lib/inventory/releaseReport': report,
    '@/lib/inventory/lock': {
      withInventoryLock: (work) => { const run = chain.then(work); chain = run.catch(() => {}); return run; },
    },
    '@/lib/inventory/service': {
      loadBalances,
      InventoryBlockedError: Blocked,
      InventoryValidationError: Invalid,
      requireAction: (actor, action) => { if (!domain.canPerform(actor.level, action)) throw new Coded('Forbidden', 403); },
      labels: async () => ({
        product: (id) => ({ P1: 'Elbow', P2: 'Tee' })[id] || id,
        warehouse: () => 'AZI',
        activeWarehouse: (id) => id === 'W1',
      }),
    },
    '@/lib/inventory/sheets': {
      listMovements: async () => structuredClone(db.movements),
      appendMovements: async (rows) => {
        if (db.failAppend) throw new Error('Movement write failed');
        const created = rows.map((row, i) => ({ ...row, movementId: `MOV-${db.movements.length + i + 1}` }));
        db.movements.push(...created);
        return created;
      },
      setMovementStatus: async (ids, status) => { for (const m of db.movements) if (ids.includes(m.movementId)) m.status = status; },
    },
    '@/lib/inventory/releaseSheets': {
      listReleases: async () => structuredClone(db.releases),
      appendRelease: async (input) => {
        const created = { ...input, releaseId: `RLS-${db.releases.length + 1}`, releaseNo: domain.nextReleaseNo(db.releases.map((r) => r.releaseNo), input.date) };
        db.releases.push(created);
        return structuredClone(created);
      },
      setReleaseStatus: async (id, status) => {
        if (db.failStatus) throw new Error('Header write failed');
        db.releases.find((r) => r.releaseId === id).status = status;
      },
    },
    '@/lib/userSheets': { getUsers: async () => [{ userId: 'T1', fullName: 'Tech One' }] },
    '@/lib/companySheets': { getCompanies: async () => [{ companyId: 'C1' }] },
    '@/lib/deliverySheets': {
      getDeliveryReceipts: async () => [
        { drNumber: 4121, date: '2026-12-02', companyId: 'C1', status: 'printed' },
        { drNumber: 8, date: '2026-12-02', companyId: 'C1', status: 'cancelled' },
      ],
    },
  };
  const service = load('src/lib/inventory/releaseService.ts', mocks);
  const onHand = async (productId = 'P1') => (await loadBalances()).balances.get(domain.stockKey('W1', productId))?.onHand ?? 0;
  return { db, service, onHand };
}

const staff = { userId: 'U1', level: 'operate' };
const input = (items, patch = {}) => ({
  date: TODAY, warehouseId: 'W1', technicianUserId: 'T1', purpose: 'PMS', companyId: '', drNumber: null, note: '',
  items: items.map(([productId, qty]) => ({ productId, qty })), ...patch,
});
const untouched = (db) => { assert.equal(db.releases.length, 0); assert.equal(db.movements.length, 1); };

(async () => {
  {
    const { db, service } = world();
    const viewer = { userId: 'U2', level: 'view' };
    await assert.rejects(service.createRelease(input([['P1', 1]]), viewer), (e) => e.status === 403);
    await assert.rejects(service.cancelRelease('RLS-1', viewer), (e) => e.status === 403);
    untouched(db);
  }
  {
    const { db, service, onHand } = world();
    const { release } = await service.createRelease(input([['P1', 5]]), staff);
    assert.equal(await onHand(), 15);
    assert.equal(release.status, 'released');
    assert.equal(release.technicianName, 'Tech One');
    assert.deepEqual(release.items, [{ productId: 'P1', qty: 5 }]);
    const cancelled = await service.cancelRelease(release.releaseId, staff);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(db.releases[0].status, 'cancelled');
    assert.equal(await onHand(), 20);
    await assert.rejects(service.cancelRelease(release.releaseId, staff), /already cancelled/i);
  }
  {
    const { db, service } = world();
    await assert.rejects(service.createRelease(input([['P1', 21]]), staff), (e) => e.status === 409);
    await assert.rejects(service.createRelease(input([['P1', 12], ['P1', 12]]), staff), (e) => e.status === 409 && /needs 24/.test(e.message));
    await assert.rejects(service.createRelease(input([['P1', 25], ['P2', 1]]), staff), (e) => /Elbow/.test(e.message) && /Tee/.test(e.message));
    await assert.rejects(service.createRelease(input([['P2', 1]]), staff), (e) => e.status === 409);
    untouched(db);
  }
  {
    const { service, onHand } = world();
    const { release, check } = await service.createRelease(input([['P1', 18]]), staff);
    assert.equal(check.result, 'needs_approval');
    assert.equal(release.status, 'released');
    assert.equal(await onHand(), 2);
  }
  {
    const { service, onHand } = world();
    const { check } = await service.createRelease(input([['P1', 4]], { date: '2026-11-30' }), staff);
    assert.equal(check.skipped.length, 1);
    assert.equal(await onHand(), 20);
  }
  {
    const { db, service } = world();
    for (const patch of [{ technicianUserId: 'NOBODY' }, { warehouseId: 'W9' }, { companyId: 'C9' }, { drNumber: 8 }]) {
      await assert.rejects(service.createRelease(input([['P1', 1]], patch), staff), (e) => e.status === 422);
    }
    untouched(db);
    const { release } = await service.createRelease(input([['P1', 1]], { drNumber: 4121 }), staff);
    assert.equal(release.companyId, 'C1');
  }
  {
    const { service, onHand } = world();
    const results = await Promise.allSettled([service.createRelease(input([['P1', 15]]), staff), service.createRelease(input([['P1', 15]]), staff)]);
    assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
    assert.equal(await onHand(), 5);
  }
  {
    const { db, service, onHand } = world();
    db.failAppend = true;
    await assert.rejects(service.createRelease(input([['P1', 5]]), staff), /Movement write failed/);
    assert.equal(db.releases[0].status, 'cancelled');
    assert.equal(await onHand(), 20);
  }
  {
    const { db, service } = world();
    db.failAppend = true;
    db.failStatus = true;
    await assert.rejects(service.createRelease(input([['P1', 5]]), staff), /Movement write failed/);
    assert.equal(db.releases[0].status, 'released');
    assert.equal(report.toReleaseViews(db.releases, db.movements)[0].incomplete, true);
    db.failStatus = false;
    assert.equal((await service.cancelRelease(db.releases[0].releaseId, staff)).status, 'cancelled');
  }
  {
    const { db, service, onHand } = world();
    const { release } = await service.createRelease(input([['P1', 5]]), staff);
    db.failStatus = true;
    await assert.rejects(service.cancelRelease(release.releaseId, staff), /Header write failed/);
    assert.equal(await onHand(), 20, 'Stock lines are voided before the header changes');
  }
  console.log('Stock release service tests passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
