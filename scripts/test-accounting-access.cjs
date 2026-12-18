/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const fixture = { exports: {} };
const output = ts.transpileModule(fs.readFileSync("src/lib/auth/accountingAccess.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
new Function("module", "exports", output)(fixture, fixture.exports);
const ok = fixture.exports.isAllowedForAccounting;

const allowed = [
  ["GET", "/"], ["GET", "/dashboard/service-invoices"], ["GET", "/dashboard/sales-invoices"],
  ["GET", "/api/auth/me"], ["GET", "/api/companies"], ["GET", "/api/users"],
  ["GET", "/api/images/drive/abc123"],
  ["GET", "/api/service-invoices"], ["GET", "/api/service-invoices/1801"],
  ["GET", "/api/sales-invoices"], ["GET", "/api/sales-invoices/55"],
  ["POST", "/api/auth/login"], ["POST", "/api/auth/logout"],
  ["GET", "/dashboard/account"], ["GET", "/api/account"], ["PATCH", "/api/account"],
  ["POST", "/api/account/password"], ["POST", "/api/account/avatar"], ["DELETE", "/api/account/avatar"],
];
const blocked = [
  ["POST", "/api/service-invoices"], ["PUT", "/api/service-invoices/1801"],
  ["PATCH", "/api/service-invoices/1801"], ["DELETE", "/api/sales-invoices/55"],
  ["GET", "/api/service-invoices/save-pdf"], ["GET", "/api/service-invoices/tracker-sync"],
  ["GET", "/api/service-invoices/upload-scanned"], ["GET", "/api/service-invoices/test-duplicate-items"],
  ["GET", "/api/sales-invoices/upload-scanned"], ["GET", "/api/service-invoices/1801/manual-completion"],
  ["POST", "/api/users"], ["GET", "/api/users/some-id"], ["POST", "/api/companies"],
  ["DELETE", "/api/companies/x.png"], ["POST", "/api/collections/history"],
  ["GET", "/api/purchase-orders"], ["GET", "/api/a-route-added-later"],
  ["DELETE", "/api/account"], ["PUT", "/api/account"], ["GET", "/api/account/password"],
  ["GET", "/dashboard"], ["GET", "/dashboard/users"], ["POST", "/dashboard/service-invoices"],
];
for (const [m, p] of allowed) assert.equal(ok(m, p), true, `${m} ${p} should be allowed`);
for (const [m, p] of blocked) assert.equal(ok(m, p), false, `${m} ${p} should be blocked`);
// Opening invoice details syncs PO/TR onto the linked Delivery Receipt. The
// view-only role gets the same values without that write.
function load(file, mocks, options = {}) {
  const mod = { exports: {} };
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, ...options } }).outputText;
  new Function("require", "module", "exports", js)((id) => (Object.hasOwn(mocks, id) ? mocks[id] : id.startsWith("@/") ? (require("./lib/sheets-mode-stubs.cjs").SHEETS_MODE_STUBS[id] ?? {}) : require(id)), mod, mod.exports);
  return mod.exports;
}

async function resolveReferences(options) {
  let writes = 0;
  const row = ["4089", "", "C1", "OLD-PO", "OLD-TR"];
  row[18] = "SO-ID";
  const sheets = { spreadsheets: { values: {
    get: async ({ range }) => ({ data: { values: /!A2:A$/.test(range) ? [["4089"]] : [row] } }),
    batchUpdate: async () => { writes += 1; return {}; },
  } } };
  const googleSheets = { getSheetsClient: async () => sheets, getDatabaseSpreadsheetId: async () => "sheet", withSharedReads: (run) => run() };
  const { resolveDeliveryReceiptReferences } = load("src/lib/deliverySheets.ts", {
    "@/lib/googleSheets": googleSheets,
    "@/lib/recordRow": load("src/lib/recordRow.ts", { "@/lib/googleSheets": googleSheets }),
    "@/lib/deliveryReference": load("src/lib/deliveryReference.ts", {}),
    "@/lib/salesOrders/service": { getOrderDetail: async () => ({ order: { customerPONo: "NEW-PO", salesOrderNo: "NEW-TR" } }) },
  });
  const result = await resolveDeliveryReceiptReferences(4089, options);
  assert.deepEqual([result.poNo, result.trNo], ["NEW-PO", "NEW-TR"]);
  return writes;
}

async function persistPassedByDetailRoute(file, roleId) {
  let seen;
  const sheets = { spreadsheets: { values: {
    get: async ({ range }) => {
      if (/!A2:A$/.test(range)) return { data: { values: [["1801"]] } };
      const row = ["1801"];
      row[11] = "4089";
      return { data: { values: [row] } };
    },
  } } };
  const googleSheets = { getSheetsClient: async () => sheets, getDatabaseSpreadsheetId: async () => "sheet", withSharedReads: (run) => run() };
  const { GET } = load(file, {
    "@/lib/recordRow": load("src/lib/recordRow.ts", { "@/lib/googleSheets": googleSheets }),
    "@/lib/auth/session": { requireAuthenticatedSession: async () => ({ userId: "u1", roleId }), isAdminUser: () => false, isViewOnlyUser: (user) => user.roleId === 3 },
    "@/lib/googleSheets": { getSheetsClient: async () => sheets, getDatabaseSpreadsheetId: async () => "sheet", withSharedReads: (run) => run() },
    "@/lib/serviceInvoiceSheets": { resolvePreparedByPosition: async () => "" },
    "@/lib/salesInvoiceSheets": { resolvePreparedByPosition: async () => "" },
    // Stop the handler right after the call under test.
    "@/lib/deliverySheets": { resolveDeliveryReceiptReferences: async (_dr, options) => { seen = options; throw new Error("stop"); } },
  });
  const { error } = console;
  console.error = () => {};
  try {
    await GET(new Request("http://local/"), { params: Promise.resolve({ invoiceNo: "1801" }) });
  } finally {
    console.error = error;
  }
  return seen?.persist ?? true;
}

// A GET route added beside [invoiceNo] would match the invoice number pattern,
// so every such folder must be named in the allow-list's exclusions.
function assertSiblingRoutesBlocked() {
  for (const kind of ["service-invoices", "sales-invoices"]) {
    for (const entry of fs.readdirSync(`src/app/api/${kind}`, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "[invoiceNo]") continue;
      assert.equal(ok("GET", `/api/${kind}/${entry.name}`), false, `add "${entry.name}" to NOT_INVOICE_NO in accountingAccess.ts`);
    }
  }
}

// Tracker badge explanations in the register's "Payment and scan" column. The
// stubs render popover content inline, so its buttons are visible here.
function invoiceColumns(viewOnly) {
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  let columns;
  const Stub = ({ children, title } = {}) => (title ? React.createElement("span", { title }, children) : typeof children === "function" ? null : children ?? []);
  const EntityTable = (props) => { columns = props.columns; return null; };
  const stubs = new Proxy({}, { get: (_, key) => (key === "__esModule" ? true : key === "EntityTable" ? EntityTable : Stub) });
  const file = "src/app/dashboard/service-invoices/service-invoices-client.tsx";
  const mocks = { "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams() } };
  for (const [, id] of fs.readFileSync(file, "utf8").matchAll(/from "((?:@\/|\.)[^"]+)"/g)) mocks[id] = stubs;
  mocks["@/lib/serviceInvoiceFilters"] = new Proxy({}, { get: (_, key) => (key === "__esModule" ? true : key.endsWith("_CATEGORIES") ? [] : Stub) });
  const presentation = "@/lib/serviceInvoiceDiscounts";
  if (mocks[presentation]) mocks[presentation] = new Proxy({}, { get: (_, key) => (key === "__esModule" ? true : key === "invoiceTotals" ? () => ({ grandTotal: 0 }) : Stub) });
  const Client = load(file, mocks, { jsx: ts.JsxEmit.ReactJSX }).default;
  renderToStaticMarkup(React.createElement(Client, { isAdmin: !viewOnly, viewOnly }));
  return columns;
}

// Every row action that changes data, for an open invoice with a Sales Order.
function rowActions(viewOnly) {
  const { renderToStaticMarkup } = require("react-dom/server");
  const cell = invoiceColumns(viewOnly).find((column) => column.id === "actions").cell;
  return renderToStaticMarkup(cell({ row: { original: { invoiceNo: "1801", status: "created", salesOrderId: "SO", driveFileLink: "x" } } }));
}

function trackerHints(viewOnly) {
  const { renderToStaticMarkup } = require("react-dom/server");
  const cell = invoiceColumns(viewOnly).find((column) => column.accessorKey === "paymentStatus").cell;
  return ["failed", "needs_review"].map((trackerSyncStatus) => renderToStaticMarkup(cell({ row: { original: { trackerSyncStatus } } })));
}

async function main() {
  assertSiblingRoutesBlocked();
  const changes = /Upload scanned|Service Report|service complet|End invoice|Edit /;
  assert.doesNotMatch(rowActions(true), changes, "view-only users get no row action that changes data");
  assert.match(rowActions(false), changes);
  for (const hint of trackerHints(true)) {
    assert.match(hint, /tracker/i);
    assert.doesNotMatch(hint, /Sync to tracker/, "view-only users have no Sync to tracker button");
  }
  for (const hint of trackerHints(false)) assert.match(hint, /Sync to tracker/, "admins can sync from the badge");
  assert.equal(await resolveReferences(undefined), 1, "staff still sync the Delivery Receipt");
  assert.equal(await resolveReferences({ persist: false }), 0, "persist: false must not write");
  for (const file of ["src/app/api/service-invoices/[invoiceNo]/route.ts", "src/app/api/sales-invoices/[invoiceNo]/route.ts"]) {
    assert.equal(await persistPassedByDetailRoute(file, 3), false, `${file} must not write for the view-only role`);
    assert.equal(await persistPassedByDetailRoute(file, 2), true, `${file} must keep syncing for staff`);
  }
  console.log("accounting access: ok");
}

main().catch((error) => { console.error(error); process.exit(1); });
