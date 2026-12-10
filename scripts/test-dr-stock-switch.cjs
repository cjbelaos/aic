/* eslint-disable @typescript-eslint/no-require-imports -- Isolated route harness. */
// With DR stock deduction switched off, saving a DR neither checks nor takes stock.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

function load(file, mocks = {}) {
  const mod = { exports: {} };
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", js)((id) => (Object.hasOwn(mocks, id) ? mocks[id] : id.startsWith("@/") ? (require("./lib/sheets-mode-stubs.cjs").SHEETS_MODE_STUBS[id] ?? {}) : require(id)), mod, mod.exports);
  return mod.exports;
}

const STOP = new Error("stop after write");

/** Real routes and DR guard; records what reaches the sheet writer. */
function harness({ deduction, stored }) {
  const seen = { writes: [], guards: 0, warehouseChecks: 0, locked: false };
  const write = (payload) => {
    seen.writes.push({ ...payload, insideLock: seen.locked });
    throw STOP;
  };
  const session = { requireAuthenticatedSession: async () => ({ userId: "u1", userRoleId: 1, fullName: "Admin" }) };
  const deliverySheets = {
    getDeliveryReceipts: async () => (stored ? [stored] : []),
    processDeliveryReceipt: async (body) => write(body),
    updateDeliveryReceipt: async (_dr, body) => write(body),
  };
  const common = {
    "@/lib/auth/session": session,
    "@/lib/deliverySheets": deliverySheets,
    "@/lib/inventory/deductionSwitch": { DR_STOCK_DEDUCTION: deduction },
    "@/lib/inventory/domain": { isCountedDrStatus: (s) => ["created", "printed", "completed"].includes(String(s ?? "").toLowerCase()) },
    "@/lib/inventory/lock": { withInventoryLock: async (work) => { seen.locked = true; try { return await work(); } finally { seen.locked = false; } }, InventoryWriteConflict: class extends Error {} },
    "@/lib/inventory/service": {
      guardDrStock: async (input) => { seen.guards += 1; return { status: input.requestedStatus, selfApproved: false, check: { result: "ok", lines: [] } }; },
      InventoryBlockedError: class extends Error {}, InventoryForbiddenError: class extends Error {}, InventoryValidationError: class extends Error {},
    },
    "@/lib/inventory/access": { getAccessLevel: async () => "operate", requireInventoryAction: async () => "manage" },
    "@/lib/warehouseSheets": { getWarehouses: async () => { seen.warehouseChecks += 1; return [{ warehouseId: "WH-A", active: true }, { warehouseId: "WH-B", active: true }]; } },
    "@/lib/deliverySources": load("src/lib/deliverySources.ts"),
    "@/lib/deliveryReference": load("src/lib/deliveryReference.ts"),
    "@/lib/salesOrders/errors": { SalesOrderError: class extends Error {} },
    // Finalizing a draft reads agreements; there are none here.
    "@/lib/contractSheets": { getContracts: async () => [] },
    "@/lib/contractItemSheets": { getContractItems: async () => [] },
    "@/lib/contractReleases/lines": { contractLinesForDelivery: () => [], validateContractLines: () => ({ ok: true }) },
    "@/lib/contractStatus": { manilaToday: () => "2026-12-05" },
  };
  const drGuard = load("src/lib/inventory/drGuard.ts", common);
  const mocks = { ...common, "@/lib/inventory/drGuard": drGuard };
  return { seen, route: (file) => load(file, mocks) };
}

const request = (body) => new Request("http://local/", { method: "POST", body: JSON.stringify(body) });
const params = { params: Promise.resolve({ id: "4089" }) };
const items = [{ description: "Item", quantity: 2, unit: "pc" }];
const newDr = { companyId: "C1", date: "2026-12-05", preparedBy: "Prep", deliveredBy: "Driver", status: "printed", items };
const storedDr = (status, warehouseId) => ({ drNumber: 4089, companyId: "C1", date: "2026-12-05", status, warehouseId, items });

async function run(options, file, method, body) {
  const { seen, route } = harness(options);
  const { error } = console;
  console.error = () => {};
  try {
    const response = await route(file)[method](request(body), params);
    assert.equal(seen.writes.length, 1, `expected a write, got ${response.status} ${await response.text()}`);
  } finally {
    console.error = error;
  }
  return { ...seen, write: seen.writes[0] };
}

const CREATE = "src/app/api/deliveries/route.ts";
const UPDATE = "src/app/api/deliveries/[id]/route.ts";
const APPROVE = "src/app/api/inventory/approvals/dr/[id]/route.ts";

async function main() {
  let r = await run({ deduction: false }, CREATE, "POST", { ...newDr });
  assert.deepEqual([r.write.status, r.write.warehouseId, r.write.requestedStatus, r.write.approvedBy], ["printed", "", "", ""]);
  assert.equal(r.guards + r.warehouseChecks, 0, "a new DR needs no warehouse and no stock check");
  assert.equal(r.write.insideLock, true, "the write stays inside the inventory lock");

  r = await run({ deduction: false }, CREATE, "POST", { ...newDr, warehouseId: "WH-A" });
  assert.equal(r.write.warehouseId, "", "a warehouse sent by an old browser tab is ignored");

  // A DR that was not yet deducting must not start from its stored warehouse.
  for (const status of ["draft", "pending_approval", "rejected", "cancelled"]) {
    r = await run({ deduction: false, stored: storedDr(status, "WH-A") }, UPDATE, "PUT", { status: "printed" });
    assert.equal(r.write.warehouseId, "", `${status} DR must be saved with no warehouse`);
    assert.equal(r.guards, 0);
  }

  // A DR that already deducted keeps its warehouse, so past stock stays deducted.
  r = await run({ deduction: false, stored: storedDr("printed", "WH-A") }, UPDATE, "PUT", { items: [{ ...items[0], quantity: 3 }] });
  assert.equal(r.write.warehouseId ?? "WH-A", "WH-A");
  assert.equal(r.guards, 0, "edits are not stock-checked");
  r = await run({ deduction: false, stored: storedDr("printed", "WH-A") }, UPDATE, "PUT", { status: "cancelled", warehouseId: "" });
  assert.equal(r.write.warehouseId, "WH-A");
  r = await run({ deduction: false, stored: storedDr("printed", "WH-A") }, UPDATE, "PUT", { warehouseId: "WH-B" });
  assert.deepEqual([r.write.warehouseId, r.warehouseChecks], ["WH-B", 1], "a changed warehouse is still validated");
  r = await run({ deduction: false, stored: storedDr("completed", "") }, UPDATE, "PUT", { warehouseId: "WH-A" });
  assert.equal(r.write.warehouseId, "", "a DR outside inventory stays outside");

  r = await run({ deduction: false, stored: { ...storedDr("pending_approval", "WH-A"), requestedStatus: "printed" } }, APPROVE, "POST", { decision: "approve" });
  assert.deepEqual([r.write.status, r.write.warehouseId, r.guards], ["printed", "", 0]);

  // Switched on, nothing changes.
  r = await run({ deduction: true }, CREATE, "POST", { ...newDr, warehouseId: "WH-A" });
  assert.deepEqual([r.write.warehouseId, r.guards], ["WH-A", 1]);
  r = await run({ deduction: true, stored: storedDr("draft", "WH-A") }, UPDATE, "PUT", { status: "printed" });
  assert.deepEqual([r.write.warehouseId, r.guards], ["WH-A", 1]);
  r = await run({ deduction: true, stored: { ...storedDr("pending_approval", "WH-A"), requestedStatus: "printed" } }, APPROVE, "POST", { decision: "approve" });
  assert.deepEqual([r.write.warehouseId, r.guards], [undefined, 1]);

  assert.equal(load("src/lib/inventory/deductionSwitch.ts").DR_STOCK_DEDUCTION, false, "deduction is switched off");
  console.log("dr stock switch: ok");
}

main().catch((error) => { console.error(error); process.exit(1); });
