/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const mod = { exports: {} };
const js = ts.transpileModule(fs.readFileSync("src/lib/googleSheets.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
new Function("require", "module", "exports", js)(require, mod, mod.exports);

function fake(updatedRange, gapValues) {
  const log = { gap: undefined, moves: [] };
  const sheets = { spreadsheets: {
    get: async () => ({ data: { sheets: [{ properties: { sheetId: 7, title: "DeliveryReceipts" } }] } }),
    batchUpdate: async ({ requestBody }) => log.moves.push(requestBody.requests[0].cutPaste),
    values: {
      append: async () => ({ data: { updates: { updatedRange } } }),
      get: async ({ range }) => { log.gap = range; return { data: { values: gapValues } }; },
    },
  } };
  const run = () => mod.exports.guardAppends(sheets).spreadsheets.values.append({ spreadsheetId: "test", range: "DeliveryReceipts!A2:AA" });
  return { log, run };
}

async function main() {
  let t = fake("DeliveryReceipts!A515:S515");
  assert.equal((await t.run()).data.updates.updatedRange, "DeliveryReceipts!A515:S515");
  assert.equal(t.log.moves.length, 0, "A correctly placed row is left alone");

  const warn = console.warn;
  console.warn = () => {};
  try {
    // The two failures seen on the live sheet: starting at column G, then at column Y.
    for (const [written, gap, start] of [["DeliveryReceipts!G515:Y515", "DeliveryReceipts!A515:F515", 6], ["DeliveryReceipts!Y516:AQ516", "DeliveryReceipts!A516:S516", 24]]) {
      t = fake(written);
      const row = written.match(/\d+$/)[0];
      assert.equal((await t.run()).data.updates.updatedRange, `DeliveryReceipts!A${row}:S${row}`);
      assert.equal(t.log.gap, gap);
      assert.equal(t.log.moves[0].source.startColumnIndex, start);
      assert.equal(t.log.moves[0].source.endColumnIndex, start + 19);
      assert.deepEqual(t.log.moves[0].destination, { sheetId: 7, rowIndex: Number(row) - 1, columnIndex: 0 });
    }
  } finally { console.warn = warn; }

  t = fake("DeliveryReceipts!G515:Y515", [["existing"]]);
  await assert.rejects(t.run(), /wrong columns/);
  assert.equal(t.log.moves.length, 0, "Existing data is never overwritten");
  console.warn = () => {};
  try {
    t = fake("'DeliveryReceipts'!E300:N300");
    assert.equal((await t.run()).data.updates.updatedRange, "'DeliveryReceipts'!A300:J300", "Quoted tab names are handled");
  } finally { console.warn = warn; }
  console.log("PASS sheet append guard");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
