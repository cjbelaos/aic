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
  ["GET", "/dashboard"], ["GET", "/dashboard/users"], ["POST", "/dashboard/service-invoices"],
];
for (const [m, p] of allowed) assert.equal(ok(m, p), true, `${m} ${p} should be allowed`);
for (const [m, p] of blocked) assert.equal(ok(m, p), false, `${m} ${p} should be blocked`);
console.log("accounting access: ok");
