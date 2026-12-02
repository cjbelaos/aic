// Stock releases — domain rules. A release is consumed stock handed to a technician.

import assert from "node:assert/strict";
import {
  buildHistoryRows,
  canPerform,
  computeBalances,
  manilaToday,
  mergeReleaseItems,
  nextReleaseNo,
  parseSourceType,
  releaseMovements,
  resolveReleaseDr,
  stockKey,
  validateReleaseInput,
  validateVoid,
  type StockMovement,
} from "../../src/lib/inventory/domain.ts";

const tracked = new Set(["P1", "P2"]);
const ok = { date: "2026-12-02", warehouseId: "W1", technicianUserId: "U1", purpose: "PMS", companyId: "", drNumber: null, note: "", items: [{ productId: "P1", qty: 5 }] };
const check = (patch: object) => validateReleaseInput({ ...ok, ...patch }, tracked, "2026-12-02");

assert.equal(check({}), null);
assert.match(check({ date: "2026-12-03" })!, /future/i);
assert.match(check({ date: "nope" })!, /date/i);
assert.match(check({ warehouseId: "" })!, /warehouse/i);
assert.match(check({ technicianUserId: "" })!, /technician/i);
assert.match(check({ purpose: "Gift" })!, /purpose/i);
assert.match(check({ purpose: "Other" })!, /note/i);
assert.equal(check({ purpose: "Other", note: "loan" }), null);
assert.match(check({ items: [] })!, /at least one/i);
assert.match(check({ items: [{ productId: "P9", qty: 1 }] })!, /track/i);
for (const qty of [0, -1, NaN]) assert.match(check({ items: [{ productId: "P1", qty }] })!, /greater than 0/i);

// Just after midnight in Manila is already the next day.
assert.equal(manilaToday(new Date("2026-12-01T16:00:00Z")), "2026-12-02");
assert.deepEqual(
  mergeReleaseItems([{ productId: "P1", qty: 12 }, { productId: "P2", qty: 1 }, { productId: "P1", qty: 12 }]),
  [{ productId: "P1", qty: 24 }, { productId: "P2", qty: 1 }],
);
assert.equal(nextReleaseNo([], "2026-12-02"), "REL-2026-0001");
assert.equal(nextReleaseNo(["REL-2026-0007", "REL-2025-0099"], "2026-12-02"), "REL-2026-0008");
assert.equal(parseSourceType("release"), "RELEASE");
assert.equal(parseSourceType("TRANSFER"), "TRANSFER");
assert.equal(parseSourceType(""), "ENTRY");

const drs = [
  { drNumber: 4121, date: "2026-12-02", companyId: "C1", forCompanyId: "", status: "printed" },
  { drNumber: 7, date: "2026-12-02", companyId: "BILL", forCompanyId: "C2", status: "created" },
  { drNumber: 8, date: "2026-12-02", companyId: "C1", forCompanyId: "", status: "Cancelled" },
];
assert.deepEqual(resolveReleaseDr(null, "", drs), { companyId: "" });
assert.deepEqual(resolveReleaseDr(4121, "", drs), { companyId: "C1" });
assert.deepEqual(resolveReleaseDr(7, "", drs), { companyId: "C2" });
assert.deepEqual(resolveReleaseDr(7, "BILL", drs), { companyId: "BILL" });
for (const bad of [resolveReleaseDr(4121, "C2", drs), resolveReleaseDr(8, "", drs), resolveReleaseDr(999, "", drs)]) assert.ok("error" in bad);

assert.equal(canPerform("operate", "release:create"), true);
assert.equal(canPerform("operate", "release:cancel"), true);
assert.equal(canPerform("view", "release:create"), false);

const rows = releaseMovements(
  { releaseId: "RLS-000001", releaseNo: "REL-2026-0001", date: "2026-12-02", warehouseId: "W1", note: "", items: [{ productId: "P1", qty: 5 }] },
  "U1",
  "now",
);
assert.equal(rows[0].qty, -5);
assert.equal(rows[0].type, "RELEASE");
assert.equal(rows[0].sourceType, "RELEASE");
assert.equal(rows[0].sourceId, "RLS-000001");
assert.equal(rows[0].referenceNo, "REL-2026-0001");

const opening: StockMovement = { movementId: "MOV-1", date: "2026-12-01", warehouseId: "W1", productId: "P1", qty: 20, type: "OPENING", sourceType: "ENTRY", sourceId: "", referenceNo: "", note: "", status: "active", createdBy: "U1", createdAt: "" };
const out: StockMovement = { ...rows[0], movementId: "MOV-2" };
const onHand = (movements: StockMovement[]) =>
  computeBalances({ movements, drLines: [], safety: [], trackedProductIds: tracked }).get(stockKey("W1", "P1"))!.onHand;
assert.equal(onHand([opening, out]), 15);
assert.equal(onHand([opening, { ...out, status: "void" }]), 20);
assert.equal(onHand([opening, { ...out, date: "2026-11-30" }]), 20);
assert.match(validateVoid(out, new Map())!, /cancel the release/i);
assert.deepEqual(
  buildHistoryRows({ movements: [out], drLines: [], transferNos: new Map() })[0].source,
  { kind: "RELEASE", id: "RLS-000001", label: "REL-2026-0001" },
);
