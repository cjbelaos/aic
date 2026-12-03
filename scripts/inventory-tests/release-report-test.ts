// Stock releases — list views, filters, totals, export rows and the printable slip.

import assert from "node:assert/strict";
import { releaseMovements, type StockMovement, type StockRelease } from "../../src/lib/inventory/domain.ts";
import { filterReleases, releaseCompanyOptions, releaseExportRows, releaseTotals, saveFailureMessage, toReleaseViews, type ReleaseFilters } from "../../src/lib/inventory/releaseReport.ts";
import { releaseSlipHtml } from "../../src/lib/inventory/releaseSlip.ts";

const release = (id: string, patch: Partial<StockRelease> = {}): StockRelease => ({
  releaseId: id, releaseNo: `REL-2026-000${id.slice(1)}`, date: "2026-12-02", warehouseId: "W1",
  technicianUserId: "U1", technicianName: "Tech One", purpose: "PMS", companyId: "C1", drNumber: 4121,
  note: "", status: "released", createdBy: "U9", createdAt: "", ...patch,
});
const releases = [
  release("R1"),
  release("R2", { date: "2026-12-03", technicianUserId: "U2", technicianName: "Tech Two", purpose: "Repair", companyId: "C2", drNumber: null, warehouseId: "W2" }),
  release("R3", { date: "2026-12-01", status: "cancelled" }),
];
const moves = (r: StockRelease, items: [string, number][], status: "active" | "void" = "active"): StockMovement[] =>
  releaseMovements({ ...r, items: items.map(([productId, qty]) => ({ productId, qty })) }, "U9", "now")
    .map((m, i) => ({ ...m, movementId: `${r.releaseId}-${i}`, status }));
const movements = [
  ...moves(releases[0], [["P1", 5], ["P2", 1]]),
  ...moves(releases[1], [["P1", 3]]),
  ...moves(releases[2], [["P1", 9]], "void"),
];
const products: Record<string, { code: string; name: string; unit: string }> = {
  P1: { code: "PA-001", name: 'ELBOW 1" <x>', unit: "PC" },
  P2: { code: "PA-002", name: "TEFLON Tape", unit: "ROLL" },
};
const product = (id: string) => products[id];
const names = { product, warehouse: (id: string) => `Warehouse ${id}`, company: (id: string) => (id ? `Customer ${id}` : "") };

const views = toReleaseViews(releases, movements);
assert.deepEqual(views.map((v) => v.releaseId), ["R2", "R1", "R3"]);
const view = (id: string) => views.find((v) => v.releaseId === id)!;
assert.deepEqual(view("R1").items, [{ productId: "P1", qty: 5 }, { productId: "P2", qty: 1 }]);
assert.equal(view("R3").incomplete, false);
assert.deepEqual(view("R3").items, [{ productId: "P1", qty: 9 }]);
const orphan = toReleaseViews([release("R4")], [])[0];
assert.equal(orphan.incomplete, true);
assert.deepEqual(orphan.items, []);

const none: ReleaseFilters = { from: "", to: "", technicianUserId: "", purpose: "", companyId: "", warehouseId: "", productQuery: "", showCancelled: false };
const ids = (patch: Partial<ReleaseFilters>) => filterReleases(views, { ...none, ...patch }, product).map((r) => r.release.releaseId);
assert.deepEqual(ids({}), ["R2", "R1"]);
assert.deepEqual(ids({ showCancelled: true }), ["R2", "R1", "R3"]);
for (const showCancelled of [false, true]) {
  assert.deepEqual(releaseTotals(filterReleases(views, { ...none, showCancelled }, product)), [{ productId: "P1", qty: 8 }, { productId: "P2", qty: 1 }]);
}
for (const productQuery of ["teflon", "pa-002"]) {
  const found = filterReleases(views, { ...none, productQuery }, product);
  assert.deepEqual(found.map((r) => r.release.releaseId), ["R1"]);
  assert.deepEqual(found[0].matchedItems, [{ productId: "P2", qty: 1 }]);
  assert.equal(found[0].release.items.length, 2);
}
assert.deepEqual(ids({ from: "2026-12-02", to: "2026-12-02" }), ["R1"]);
assert.deepEqual(ids({ technicianUserId: "U2" }), ["R2"]);
assert.deepEqual(ids({ purpose: "PMS" }), ["R1"]);
assert.deepEqual(ids({ companyId: "C2" }), ["R2"]);
assert.deepEqual(ids({ warehouseId: "W2" }), ["R2"]);

const sheets = releaseExportRows(filterReleases(views, { ...none, showCancelled: true }, product), names);
assert.deepEqual(sheets.releases[0], ["Date", "Release No.", "Technician", "Purpose", "Customer", "DR", "Warehouse", "Status", "Product Code", "Product", "Qty", "Unit", "Note"]);
assert.equal(sheets.releases.length, 1 + 4);
assert.deepEqual(sheets.releases[1], ["2026-12-03", "REL-2026-0002", "Tech Two", "Repair", "Customer C2", "", "Warehouse W2", "Released", "PA-001", 'ELBOW 1" <x>', 3, "PC", ""]);
assert.equal(sheets.releases[4][7], "Cancelled");
assert.deepEqual(sheets.totals, [["Product Code", "Product", "Qty", "Unit"], ["PA-001", 'ELBOW 1" <x>', 8, "PC"], ["PA-002", "TEFLON Tape", 1, "ROLL"]]);

const html = releaseSlipHtml(view("R1"), { ...names, warehouseAddress: () => ["Lot 4", "Cabuyao"], user: () => "Releaser Name" });
for (const text of ["INTERNAL STOCK RELEASE", "REL-2026-0001", "Tech One", "Released by: Releaser Name", "Received by: Tech One", "DR #4121", "Warehouse W1", "Lot 4", "ELBOW 1&quot; &lt;x&gt;"]) {
  assert.ok(html.includes(text), `slip is missing ${text}`);
}
assert.doesNotMatch(html, /price|amount|₱/i);

// A server error can leave a release saved, so the user must look before re-entering it.
assert.match(saveFailureMessage(500, { error: "Boom" }), /Boom.*Check the release list before trying again/);
assert.match(saveFailureMessage(502, {}), /Check the release list/);
assert.match(saveFailureMessage(409, { error: "Not enough stock.", check: {} }), /Stock on Hand/);
assert.equal(saveFailureMessage(409, { error: "Another write is in progress." }), "Another write is in progress.");
assert.equal(saveFailureMessage(422, { error: "Choose a technician." }), "Choose a technician.");

// A company filled in from a DR must stay visible even when it is not in the customer list.
const companies = [
  { companyId: "C2", companyName: "Beta", customer: true },
  { companyId: "C1", companyName: "Alpha", customer: true },
  { companyId: "C3", companyName: "Gamma", customer: false },
];
assert.deepEqual(releaseCompanyOptions(companies, "").map((c) => c.companyId), ["C1", "C2"]);
assert.deepEqual(releaseCompanyOptions(companies, "C3").map((c) => c.companyId), ["C1", "C2", "C3"]);
