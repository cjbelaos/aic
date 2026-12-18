/* eslint-disable @typescript-eslint/no-require-imports -- Isolated server test with in-memory Sheets. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
function load(file, mocks) {
  const mod = { exports: {} };
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", js)(id => (Object.hasOwn(mocks, id) ? mocks[id] : id.startsWith("@/") ? (require("./lib/sheets-mode-stubs.cjs").SHEETS_MODE_STUBS[id] ?? {}) : require(id)), mod, mod.exports);
  return mod.exports;
}
async function main() {
  const header = ["CompanyId", "CompanyType", "CompanyName", "TIN", "Address", "Latitude", "Longitude", "Status", "BillingCompanyId"];
  const rows = [
    ["COMP-1", "Customer", "REGISTERED INC", "1", "MANILA", "", "", "Active", ""],
    ["COMP-2", "Customer", "OLD ROW", "", "", "", "", "Active", "COMP-1"],
  ];
  let headerRow = header.slice();
  const client = {
    spreadsheets: { values: {
      get: async ({ range }) => {
        if (range === "Companies!I1") return { data: { values: [[headerRow[8]]] } };
        if (range === "Companies!J1:M1") return { data: { values: headerRow.length > 9 ? [headerRow.slice(9)] : [] } };
        const one = /^Companies!A(\d+):M\d+$/.exec(range);
        if (one) return { data: { values: [rows[Number(one[1]) - 2]] } };
        return { data: { values: rows.map(r => r.slice()) } };
      },
      update: async ({ range, requestBody }) => {
        if (range === "Companies!J1:M1") { headerRow = headerRow.slice(0, 9).concat(requestBody.values[0]); return {}; }
        const one = /^Companies!A(\d+):M\d+$/.exec(range);
        assert.ok(one, `unexpected update ${range}`);
        rows[Number(one[1]) - 2] = requestBody.values[0];
        return {};
      },
      append: async ({ requestBody }) => { rows.push(requestBody.values[0]); return {}; },
    } },
  };
  const sheets = load("src/lib/companySheets.ts", { "@/lib/googleSheets": { getSheetsClient: async () => client, getDatabaseSpreadsheetId: async () => "sheet" } });

  const created = await sheets.addCompany({ companyType: "Customer", companyName: "new center", tin: "", address: "", status: "active", billingCompanyId: "COMP-1" }, "user-a");
  assert.deepEqual(headerRow.slice(9), ["CreatedBy", "CreatedAt", "UpdatedBy", "UpdatedAt"], "The log headers are added on first save");
  const made = rows[rows.length - 1];
  assert.equal(made[9], "user-a"); assert.equal(made[11], "user-a");
  assert.ok(!Number.isNaN(Date.parse(made[10])) && made[10] === made[12], "Create stamps matching times");
  assert.equal(created.createdBy, "user-a");

  const edited = await sheets.updateCompanyInSheets({ id: created.id, status: "inactive" }, "user-b");
  const after = rows[rows.length - 1];
  assert.equal(after[7], "Inactive");
  assert.deepEqual([after[9], after[10]], [made[9], made[10]], "An edit keeps who created it and when");
  assert.equal(after[11], "user-b"); assert.ok(after[12] >= made[10]);
  assert.equal(edited.updatedBy, "user-b");

  // A row from before logging gets only the update stamp.
  await sheets.updateCompanyInSheets({ id: "comp_3", tin: "9" }, "user-c");
  assert.equal(rows[0].length, 9, "Other rows are untouched");
  assert.deepEqual([rows[1][9], rows[1][10], rows[1][11]], ["", "", "user-c"]);

  // Adding a company with an existing name merges into it and must not copy the billing company into column J.
  await sheets.addCompany({ companyType: "Supplier", companyName: "Registered Inc", status: "active" }, "user-d");
  assert.equal(rows[0][1], "Both"); assert.equal(rows[0][8], "");
  assert.equal(rows[0][9], "", "Merging does not invent a creator"); assert.equal(rows[0][11], "user-d");

  const read = await sheets.getCompanies();
  assert.equal(read.find(c => c.companyId === created.companyId).createdBy, "user-a");
  assert.equal(read.find(c => c.companyId === "COMP-2").createdBy, undefined);

  headerRow[9] = "Something else";
  await assert.rejects(sheets.addCompany({ companyType: "Customer", companyName: "x", status: "active" }, "u"), /already in use/);
  console.log("PASS company audit log: create/update/merge stamps, kept creator, legacy rows, header guard");
}
main().catch(e => { console.error(e); process.exit(1); });
