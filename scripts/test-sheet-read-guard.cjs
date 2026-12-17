/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

function load(path) {
  const mod = { exports: {} };
  const js = ts.transpileModule(fs.readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "module", "exports", js)(require, mod, mod.exports);
  return mod.exports;
}
const { guardReads, withSharedReads } = load("src/lib/googleSheets.ts");
const { reuseFor } = load("src/lib/reuseFor.ts");

const quota = () => Object.assign(new Error("Quota exceeded for quota metric 'Read requests'"), { code: 429 });

/** A client whose reads fail `failures` times before answering. */
function fake(failures = 0) {
  const log = { reads: 0, writes: 0 };
  const read = async () => {
    log.reads += 1;
    if (failures-- > 0) throw quota();
    return { data: { values: [["a"]] } };
  };
  const write = async () => { log.writes += 1; if (log.writeFails) throw quota(); return { data: {} }; };
  const sheets = guardReads({ spreadsheets: {
    get: read,
    batchUpdate: write,
    values: { get: read, batchGet: read, append: write, update: write, batchUpdate: write, clear: write, batchClear: write },
  } }, [1, 1]);
  return { log, sheets };
}
const params = { spreadsheetId: "s", range: "Tab!A2:B" };

async function main() {
  let t = fake(2);
  assert.deepEqual((await t.sheets.spreadsheets.values.get(params)).data.values, [["a"]]);
  assert.equal(t.log.reads, 3, "A read over the limit is retried");

  t = fake(9);
  await assert.rejects(t.sheets.spreadsheets.values.get(params), /Google Sheets is busy/);
  assert.equal(t.log.reads, 3, "Retries stop after the last delay");

  t = fake();
  t.log.writeFails = true;
  await assert.rejects(t.sheets.spreadsheets.values.append(params));
  assert.equal(t.log.writes, 1, "Writes are never retried");

  t = fake();
  const get = () => t.sheets.spreadsheets.values.get(params);
  await get(); await get();
  assert.equal(t.log.reads, 2, "Save paths always read fresh");

  t = fake();
  const [first, second] = await withSharedReads(() => Promise.all([get(), get()]));
  assert.equal(t.log.reads, 1, "Identical reads are shared");
  first.data.values[0][0] = "changed";
  assert.equal(second.data.values[0][0], "a", "Each caller gets its own copy");

  await t.sheets.spreadsheets.values.update(params);
  await withSharedReads(get);
  assert.equal(t.log.reads, 2, "A write drops reused reads");

  t = fake(9);
  await t.sheets.spreadsheets.values.update(params); // forget the reads of the cases above
  await assert.rejects(withSharedReads(get));
  const before = t.log.reads;
  await assert.rejects(withSharedReads(get));
  assert.ok(t.log.reads > before, "A failure is not reused");

  let calls = 0;
  const list = reuseFor(async () => { calls += 1; if (calls === 1) throw new Error("down"); return calls; }, 10_000);
  await assert.rejects(list.get(), /down/);
  assert.equal(await list.get(), 2, "A failed load is tried again");
  assert.equal(await list.get(), 2, "A good load is reused");
  list.clear();
  assert.equal(await list.get(), 3, "clear() forces a new load");

  console.log("sheet read guard tests passed");
}
main().catch((error) => { console.error(error); process.exit(1); });
