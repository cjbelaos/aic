/* eslint-disable @typescript-eslint/no-require-imports -- Test double for the mirror's SheetIO. */
// In-memory workbook implementing the SheetIO contract (src/lib/mirror/io.ts), with FORMATTED_VALUE read-back:
// cells are kept as the exact text written, so a RAW write of "=1+1" reads back "=1+1".
//   const fake = createFakeSheets(planModule); fake.seed(id, title, rows); fake.io; fake.failNext(error); fake.batches
function createFakeSheets(planModule, { headers = {} } = {}) {
  const tabs = new Map();
  const key = (id, title) => `${id}/${title}`;
  const state = { failures: [], batches: [], reads: 0, delayMs: 0, onApply: null };
  const io = {
    async readTab(id, title) { state.reads++; return (tabs.get(key(id, title)) ?? []).map((row) => [...row]); },
    async applyBatch(id, title, plan) {
      if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
      if (state.onApply) { const hook = state.onApply; state.onApply = null; await hook(); } // runs while the batch is in flight
      const failure = state.failures.shift();
      if (failure) throw failure;
      if (!tabs.has(key(id, title))) tabs.set(key(id, title), [headers[title] ? [...headers[title]] : []]); // created on first write, like the real io
      tabs.set(key(id, title), planModule.applyPlanToGrid(tabs.get(key(id, title)), plan));
      state.batches.push({ id, title, plan });
    },
  };
  return {
    io,
    batches: state.batches,
    seed: (id, title, rows) => tabs.set(key(id, title), rows.map((row) => [...row])),
    rows: (id, title) => (tabs.get(key(id, title)) ?? []).map((row) => [...row]),
    failNext: (error) => state.failures.push(error),
    onNextApply: (hook) => { state.onApply = hook; },
    setDelay: (ms) => { state.delayMs = ms; },
    get reads() { return state.reads; },
    clearBatches: () => { state.batches.length = 0; },
  };
}
module.exports = { createFakeSheets };
