/* eslint-disable @typescript-eslint/no-require-imports -- Isolated TypeScript test harness. */
// Vehicle Schedule: Manila time handling, validation, overlap and inactive-vehicle checks, the month grid,
// the Admin department / Super Admin gate, and that every route refuses other users. No database or Sheets.
const assert = require('node:assert/strict');
const { createHarness, run } = require('./lib/ts-harness.cjs');

const core = createHarness().load('src/lib/vehicleSchedule/core.ts');
const service = createHarness().load('src/lib/vehicleSchedule/service.ts');

const payload = (over = {}) => ({
  vehicleId: 'VEH-1', startDate: '2026-12-22', startTime: '08:00', endDate: '2026-12-22', endTime: '17:00',
  departmentId: 3, assignedUserIds: ['u1'], purpose: 'Pick-up of purchased items', notes: '', ...over,
});

// ── fake store for the service ───────────────────────────────
function fakeRepo({ vehicles = {}, departments = [3], activeUsers = ['u1', 'u2'] } = {}) {
  const rows = [];
  let seq = 0;
  const tx = {
    byId: async (id) => rows.find((r) => r.bookingId === id) ?? null,
    vehicle: async (id) => vehicles[id] ?? null,
    departmentExists: async (id) => departments.includes(id),
    unknownUsers: async (ids) => ids.filter((id) => !activeUsers.includes(id)),
    overlapping: async (vehicleId, startAt, endAt, exclude) => rows.filter((r) => r.vehicleId === vehicleId && r.bookingId !== exclude && core.overlaps(r.startAt, r.endAt, startAt, endAt)),
    insert: async (input) => { const b = { ...input, bookingId: `b${++seq}` }; rows.push(b); return b; },
    update: async (id, input) => { const i = rows.findIndex((r) => r.bookingId === id); rows[i] = { ...input, bookingId: id }; return rows[i]; },
    remove: async (id) => { const i = rows.findIndex((r) => r.bookingId === id); if (i < 0) return false; rows.splice(i, 1); return true; },
  };
  const locks = [];
  return {
    rows, locks,
    list: async () => rows,
    withVehicleLock: async (actor, vehicleId, work) => { locks.push([actor, vehicleId]); return work(tx); },
    transaction: async (_actor, work) => work(tx),
  };
}
const liteAce = { vehicleId: 'VEH-1', makeAndModel: 'Lite Ace', licensePlate: 'ABC 123', status: 'active' };
const eCar = { vehicleId: 'VEH-2', makeAndModel: 'E-Car', licensePlate: '', status: 'inactive' };
const input = (over) => { const p = core.parseBookingPayload(payload(over)); assert.ok(p.ok, p.error); return p.value; };
const rejects = async (promise, status, pattern) => {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, 'BookingError');
    assert.equal(error.status, status);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
};

// ── route gate ───────────────────────────────────────────────
class FakeResponse {
  constructor(body, init = {}) { this.body = body; this.status = init.status ?? 200; }
  static json(body, init = {}) { return new FakeResponse(body, init); }
  async json() { return this.body; }
}
// Routes test `instanceof Response`; NextResponse extends Response in the app, so the fake stands in for both.
globalThis.Response = FakeResponse;
const departments = [{ departmentId: 1, departmentName: 'After Sales' }, { departmentId: 3, departmentName: 'Admin' }];

function routes({ session, superAdmin = false, postgres = true, recordDepartmentId, recordFails = false }) {
  const calls = [];
  const repo = {
    list: async () => { calls.push('list'); return []; },
    withVehicleLock: async () => { calls.push('write'); throw new Error('should not write'); },
    transaction: async () => { calls.push('write'); throw new Error('should not write'); },
  };
  const unauthorized = Response.json({ error: 'Authentication required.' }, { status: 401 });
  const h = createHarness({
    'next/server': { NextResponse: FakeResponse },
    '@/lib/auth/session': { requireAuthenticatedSession: async () => session ?? unauthorized },
    '@/lib/auth/superAdmin': { isSuperAdmin: () => superAdmin },
    '@/lib/db/postgres': { isPostgresBackend: () => postgres },
    '@/lib/departmentSheets': { getDepartments: async () => departments },
    '@/lib/userSheets': {
      getUserById: async (id) => {
        if (recordFails) throw new Error('Sheets quota');
        return session && id === session.userId ? { userId: id, departmentId: recordDepartmentId ?? session.departmentId } : null;
      },
      getUsers: async () => [],
    },
    '@/lib/vehicleSheets': { getVehicles: async () => [] },
    '@/lib/vehicleSchedule/pgRepository': { pgBookingRepository: repo },
  });
  return {
    calls,
    list: h.load('src/app/api/vehicle-schedule/route.ts'),
    one: h.load('src/app/api/vehicle-schedule/[id]/route.ts'),
    access: h.load('src/app/api/vehicle-schedule/access/route.ts'),
  };
}
const req = (query = '', body) => ({ nextUrl: new URL(`http://t/api/vehicle-schedule${query}`), json: async () => body });
const params = { params: Promise.resolve({ id: 'b1' }) };
const user = (departmentId) => ({ userId: 'u9', username: 'u9', userRoleId: 2, departmentId, positionId: 1, fullName: 'U', email: '' });

run('vehicle schedule', [
  ['Manila dates and times become instants and back', () => {
    assert.equal(core.manilaInstant('2026-12-22', '08:00'), '2026-12-22T00:00:00.000Z');
    assert.equal(core.manilaInstant('2026-12-22', '00:30'), '2026-12-21T16:30:00.000Z');
    assert.equal(core.manilaInstant('2026-02-30', '08:00'), null, 'rolled-over date accepted');
    assert.equal(core.manilaInstant('2026-12-22', '24:00'), null);
    assert.equal(core.manilaInstant('22/12/2026', '08:00'), null);
    assert.deepEqual(core.manilaParts('2026-12-21T16:30:00.000Z'), { date: '2026-12-22', time: '00:30' });
    assert.equal(core.manilaToday(new Date('2026-12-21T23:45:00Z')), '2026-12-22');
    assert.deepEqual(core.manilaDayRange('2026-12-22'), { from: '2026-12-21T16:00:00.000Z', to: '2026-12-22T16:00:00.000Z' });
  }],
  ['the booking form is validated', () => {
    const ok = core.parseBookingPayload(payload({ assignedUserIds: ['u1', ' u1 ', 'u2'], notes: '  bring keys ' }));
    assert.ok(ok.ok);
    assert.deepEqual(ok.value, { vehicleId: 'VEH-1', startAt: '2026-12-22T00:00:00.000Z', endAt: '2026-12-22T09:00:00.000Z', departmentId: 3, assignedUserIds: ['u1', 'u2'], purpose: 'Pick-up of purchased items', notes: 'bring keys' });
    const error = (over) => core.parseBookingPayload(payload(over)).error;
    assert.match(error({ vehicleId: ' ' }), /vehicle/);
    assert.match(error({ startTime: '8am' }), /start/);
    assert.match(error({ endTime: '08:00' }), /after the start/);
    assert.match(error({ endDate: '2026-12-21' }), /after the start/);
    assert.match(error({ endDate: '2027-02-01' }), /at most 31 days/);
    assert.match(error({ departmentId: null, assignedUserIds: [] }), /department or at least one user/);
    assert.ok(core.parseBookingPayload(payload({ departmentId: null })).ok, 'users alone are enough');
    assert.ok(core.parseBookingPayload(payload({ departmentId: '', assignedUserIds: ['u1'] })).ok);
    assert.ok(core.parseBookingPayload(payload({ assignedUserIds: [] })).ok, 'a department alone is enough');
    assert.match(error({ departmentId: 'x' }), /department/);
    assert.match(error({ assignedUserIds: 'u1' }), /users/);
    assert.match(error({ assignedUserIds: ['a,b'] }), /users/);
    assert.match(error({ purpose: '  ' }), /purpose/);
    assert.match(error({ purpose: 'x'.repeat(201) }), /200/);
    assert.match(error({ notes: 'x'.repeat(1001) }), /1000/);
    assert.equal(core.parseBookingPayload(null).ok, false);
    assert.deepEqual(core.decodeUserIds(core.encodeUserIds(['a', 'b'])), ['a', 'b']);
    assert.deepEqual(core.decodeUserIds(null), []);
  }],
  ['overlap: back-to-back is fine, any shared minute is not', () => {
    const b = { bookingId: 'b1', vehicleId: 'VEH-1', startAt: '2026-12-22T00:00:00.000Z', endAt: '2026-12-22T09:00:00.000Z', purpose: 'x' };
    const at = (startAt, endAt, vehicleId = 'VEH-1') => ({ vehicleId, startAt, endAt });
    assert.equal(core.findConflict([b], at('2026-12-22T09:00:00.000Z', '2026-12-22T10:00:00.000Z')), null, 'starts as the other ends');
    assert.equal(core.findConflict([b], at('2026-12-21T20:00:00.000Z', '2026-12-22T00:00:00.000Z')), null, 'ends as the other starts');
    assert.equal(core.findConflict([b], at('2026-12-22T08:59:00.000Z', '2026-12-22T10:00:00.000Z')), b);
    assert.equal(core.findConflict([b], at('2026-12-21T00:00:00.000Z', '2026-12-23T00:00:00.000Z')), b, 'covers the whole booking');
    assert.equal(core.findConflict([b], at('2026-12-22T01:00:00.000Z', '2026-12-22T02:00:00.000Z')), b, 'inside it');
    assert.equal(core.findConflict([b], at('2026-12-22T01:00:00.000Z', '2026-12-22T02:00:00.000Z', 'VEH-2')), null, 'another vehicle');
    assert.equal(core.findConflict([b], at('2026-12-22T01:00:00.000Z', '2026-12-22T02:00:00.000Z'), 'b1'), null, 'itself when editing');
  }],
  ['bookings show on every Manila day they touch', () => {
    const late = { bookingId: 'b1', vehicleId: 'VEH-1', startAt: core.manilaInstant('2026-12-22', '20:00'), endAt: core.manilaInstant('2026-12-23', '06:00') };
    const early = { bookingId: 'b2', vehicleId: 'VEH-2', startAt: core.manilaInstant('2026-12-22', '07:00'), endAt: core.manilaInstant('2026-12-22', '09:00') };
    assert.deepEqual(core.bookingsOnDay([late, early], '2026-12-22').map((b) => b.bookingId), ['b2', 'b1']);
    assert.deepEqual(core.bookingsOnDay([late, early], '2026-12-23').map((b) => b.bookingId), ['b1']);
    assert.deepEqual(core.bookingsOnDay([late, early], '2026-12-24'), []);
    const midnight = { bookingId: 'b3', vehicleId: 'VEH-1', startAt: core.manilaInstant('2026-12-22', '08:00'), endAt: core.manilaInstant('2026-12-23', '00:00') };
    assert.deepEqual(core.bookingsOnDay([midnight], '2026-12-23'), [], 'ending at midnight does not spill into the next day');
  }],
  ['the month grid starts on Sunday and covers the month', () => {
    const dec = core.monthGrid('2026-12');
    assert.equal(dec[0][0], '2026-11-29');
    assert.equal(dec[0][2], '2026-12-01');
    assert.equal(dec.at(-1)[6], '2027-01-02');
    assert.ok(dec.every((w) => w.length === 7));
    assert.equal(core.monthGrid('2026-02').length, 4, 'Feb 2026 starts on Sunday and fills four weeks');
    assert.equal(core.shiftMonth('2026-12', 1), '2027-01');
    assert.equal(core.shiftMonth('2026-01', -1), '2025-12');
    for (const bad of ['2026-00', '2026-13', '2026-1', 'Dec']) {
      assert.equal(core.isYearMonth(bad), false, bad);
      assert.throws(() => core.monthGrid(bad), /Invalid month/);
      assert.throws(() => core.shiftMonth(bad, 1), /Invalid month/);
    }
    assert.deepEqual(core.parseListRange('2026-11-29', '2027-01-02'), { from: '2026-11-28T16:00:00.000Z', to: '2027-01-02T16:00:00.000Z' });
    assert.equal(core.parseListRange('2026-12-02', '2026-12-01'), null);
    assert.equal(core.parseListRange('2026-01-01', '2026-12-31'), null, 'too long a window');
    assert.equal(core.parseListRange(null, '2026-12-01'), null);
  }],
  ['an older month load that finishes last is dropped', () => {
    const loads = core.latestOnly();
    const november = loads.begin();
    const december = loads.begin();
    assert.equal(loads.isLatest(december), true);
    assert.equal(loads.isLatest(november), false, 'the older response would overwrite the newer month');
    const january = loads.begin();
    assert.equal(loads.isLatest(december), false);
    assert.equal(loads.isLatest(january), true);
  }],
  ['times read in Manila time', () => {
    assert.equal(core.formatBookingRange(core.manilaInstant('2026-12-22', '08:00'), core.manilaInstant('2026-12-22', '17:00')).replace(/\s/g, ' '), 'Tue, Dec 22, 8:00 AM to 5:00 PM');
    assert.match(core.formatBookingRange(core.manilaInstant('2026-12-22', '08:00'), core.manilaInstant('2026-12-23', '12:00')).replace(/\s/g, ' '), /^Tue, Dec 22, 8:00 AM to Wed, Dec 23, 12:00 PM$/);
  }],
  ['only the Admin department and the Super Admin get in', () => {
    assert.equal(core.canAccessVehicleSchedule({ superAdmin: false, departmentName: 'Admin' }), true);
    assert.equal(core.canAccessVehicleSchedule({ superAdmin: false, departmentName: ' admin ' }), true);
    assert.equal(core.canAccessVehicleSchedule({ superAdmin: false, departmentName: 'After Sales' }), false);
    assert.equal(core.canAccessVehicleSchedule({ superAdmin: false, departmentName: 'Administration Office' }), false);
    assert.equal(core.canAccessVehicleSchedule({ superAdmin: false, departmentName: undefined }), false);
    assert.equal(core.canAccessVehicleSchedule({ superAdmin: true, departmentName: 'BOD' }), true);
    assert.equal(core.isVehicleBookable('active'), true);
    assert.equal(core.isVehicleBookable('Inactive'), false);
  }],
  ['booking: saves under the vehicle lock and refuses overlaps', async () => {
    const repo = fakeRepo({ vehicles: { 'VEH-1': liteAce } });
    const first = await service.createBooking(repo, 'admin1', input());
    assert.equal(first.bookingId, 'b1');
    assert.deepEqual(repo.locks, [['admin1', 'VEH-1']]);
    await rejects(service.createBooking(repo, 'admin1', input({ startTime: '16:00', endTime: '18:00' })), 409, /^Lite Ace \(ABC 123\) is already booked Tue, Dec 22, 8:00\sAM to 5:00\sPM \(Pick-up of purchased items\)\. Choose another time or vehicle\.$/);
    await service.createBooking(repo, 'admin1', input({ startTime: '17:00', endTime: '18:00' }));
    assert.equal(repo.rows.length, 2, 'back-to-back booking refused');
  }],
  ['booking: refuses inactive or missing vehicles, unknown departments and users', async () => {
    const repo = fakeRepo({ vehicles: { 'VEH-1': liteAce, 'VEH-2': eCar } });
    await rejects(service.createBooking(repo, 'a', input({ vehicleId: 'VEH-2' })), 409, /E-Car is marked Inactive/);
    await rejects(service.createBooking(repo, 'a', input({ vehicleId: 'VEH-9' })), 400, /no longer on the Vehicles list/);
    await rejects(service.createBooking(repo, 'a', input({ departmentId: 7 })), 400, /department/);
    await rejects(service.createBooking(repo, 'a', input({ assignedUserIds: ['ghost'] })), 400, /active AIC user/);
    assert.equal(repo.rows.length, 0);
  }],
  ['editing: may keep its own time, may not move onto another booking', async () => {
    const repo = fakeRepo({ vehicles: { 'VEH-1': liteAce } });
    await service.createBooking(repo, 'a', input());
    await service.createBooking(repo, 'a', input({ startDate: '2026-12-23', endDate: '2026-12-23' }));
    const same = await service.updateBooking(repo, 'a', 'b1', input({ purpose: 'Changed' }));
    assert.equal(same.purpose, 'Changed', 'overlapped itself');
    await rejects(service.updateBooking(repo, 'a', 'b1', input({ endDate: '2026-12-23', endTime: '09:00' })), 409, /already booked/);
    await rejects(service.updateBooking(repo, 'a', 'missing', input()), 404, /deleted/);
  }],
  ['editing: a booking keeps its vehicle and users after they are deactivated', async () => {
    const vehicles = { 'VEH-1': { ...liteAce }, 'VEH-2': eCar };
    const repo = fakeRepo({ vehicles, activeUsers: ['u1', 'u2'] });
    await service.createBooking(repo, 'a', input({ assignedUserIds: ['u2'] }));
    vehicles['VEH-1'].status = 'inactive';
    const kept = await service.updateBooking(repo, 'a', 'b1', input({ assignedUserIds: ['u2'], notes: 'keys at the guard' }));
    assert.equal(kept.notes, 'keys at the guard');
    await rejects(service.updateBooking(repo, 'a', 'b1', input({ vehicleId: 'VEH-2' })), 409, /Inactive/);
    const repo2 = fakeRepo({ vehicles: { 'VEH-1': liteAce }, activeUsers: ['u1', 'u2'] });
    await service.createBooking(repo2, 'a', input({ assignedUserIds: ['u2'] }));
    repo2.rows[0].assignedUserIds = ['gone'];
    assert.ok(await service.updateBooking(repo2, 'a', 'b1', input({ assignedUserIds: ['gone'] })), 'expected the edit to keep a deactivated user who was already on the booking');
    await rejects(service.updateBooking(repo2, 'a', 'b1', input({ assignedUserIds: ['gone', 'ghost'] })), 400, /active AIC user/);
  }],
  ['deleting: gone is gone', async () => {
    const repo = fakeRepo({ vehicles: { 'VEH-1': liteAce } });
    await service.createBooking(repo, 'a', input());
    await service.deleteBooking(repo, 'a', 'b1');
    await rejects(service.deleteBooking(repo, 'a', 'b1'), 404, /already deleted/);
  }],
  ['routes: other departments get 403 on every route and nothing is read or written', async () => {
    const r = routes({ session: user(1) });
    assert.equal((await r.list.GET(req('?from=2026-12-01&to=2026-12-31'))).status, 403);
    assert.equal((await r.list.POST(req('', payload()))).status, 403);
    assert.equal((await r.one.PUT(req('', payload()), params)).status, 403);
    assert.equal((await r.one.DELETE(req(), params)).status, 403);
    assert.deepEqual(r.calls, []);
    assert.equal((await (await r.access.GET()).json()).canAccess, false);
  }],
  ['routes: signed out gets 401', async () => {
    const r = routes({ session: null });
    assert.equal((await r.list.GET(req('?from=2026-12-01&to=2026-12-31'))).status, 401);
    assert.equal((await r.one.DELETE(req(), params)).status, 401);
    assert.equal((await r.access.GET()).status, 401);
  }],
  ['routes: the current department counts, not the one in the cookie', async () => {
    const moved = routes({ session: user(3), recordDepartmentId: 1 });
    assert.equal((await moved.list.GET(req('?from=2026-12-01&to=2026-12-31'))).status, 403);
    const joined = routes({ session: user(1), recordDepartmentId: 3 });
    assert.equal((await joined.list.GET(req('?from=2026-12-01&to=2026-12-31'))).status, 200);
    // A failed lookup must not fall back to the department in the cookie.
    const unreadable = routes({ session: user(3), recordFails: true });
    assert.equal((await unreadable.list.GET(req('?from=2026-12-01&to=2026-12-31'))).status, 403);
    assert.equal((await (await unreadable.access.GET()).json()).canAccess, false);
  }],
  ['routes: Admin department and Super Admin get in; bad input is refused before any write', async () => {
    const admin = routes({ session: user(3) });
    assert.equal((await (await admin.access.GET()).json()).canAccess, true);
    const listed = await admin.list.GET(req('?from=2026-11-29&to=2027-01-02'));
    assert.equal(listed.status, 200);
    assert.deepEqual(Object.keys(await listed.json()).sort(), ['bookings', 'departments', 'users', 'vehicles']);
    assert.equal((await admin.list.GET(req('?from=2026-12-01'))).status, 400);
    const bad = await admin.list.POST(req('', payload({ endTime: '07:00' })));
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /after the start/);
    assert.equal((await admin.one.PUT(req('', payload({ purpose: '' })), params)).status, 400);
    assert.deepEqual(admin.calls, ['list']);
    const boss = routes({ session: user(4), superAdmin: true });
    assert.equal((await boss.list.GET(req('?from=2026-12-01&to=2026-12-31'))).status, 200);
  }],
  ['routes: Sheets mode answers 503 instead of failing', async () => {
    const r = routes({ session: user(3), postgres: false });
    const res = await r.list.GET(req('?from=2026-12-01&to=2026-12-31'));
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /Supabase/);
    assert.equal((await (await r.access.GET()).json()).canAccess, true, 'the menu still shows, with the message on the page');
  }],
]);
