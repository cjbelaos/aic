/* eslint-disable @typescript-eslint/no-require-imports -- Unit test of the pure batch planner. */
// Mirror batch planning (plan 2026-12-18-sheets-mirror Task 4).  node scripts/test-mirror-plan.cjs
const assert = require('node:assert/strict');
const { createHarness, run } = require('./lib/ts-harness.cjs');
const { planBatch, updateRuns, applyPlanToGrid } = createHarness().load('src/lib/mirror/plan.ts');

const base = (o) => ({ rendered: new Map(), dirtyKeys: [], rowOf: new Map(), lastRow: 10, protectedColumns: [], maxRows: 500, ...o });
const R = (o) => (o instanceof Map ? o : new Map(Object.entries(o)));

run('mirror-plan', [
  ['a changed record updates its row in place', () => {
    const r = planBatch(base({ dirtyKeys: ['a'], rendered: R({ a: ['a', 'new'] }), rowOf: R({ a: 4 }) }));
    assert.deepEqual(r.plan.updates, [{ row: 4, values: ['a', 'new'] }]);
    assert.deepEqual([r.plan.appends, r.plan.deletes], [[], []]);
    assert.equal(r.rowAfter.get('a'), 4);
  }],
  ['new records append below lastRow in key order', () => {
    const r = planBatch(base({ dirtyKeys: ['b', 'a'], rendered: R({ a: ['a'], b: ['b'] }) }));
    assert.deepEqual(r.plan.appends, [['a'], ['b']]);
    assert.equal(r.rowAfter.get('a'), 11);
    assert.equal(r.rowAfter.get('b'), 12);
    assert.equal(r.lastRowAfter, 12);
  }],
  ['deletes run bottom-up and rows below shift up', () => {
    const r = planBatch(base({ dirtyKeys: ['x', 'y'], rowOf: R({ x: 3, y: 7, z: 9, w: 2 }) }));
    assert.deepEqual(r.plan.deletes, [7, 3]);
    assert.equal(r.rowAfter.get('z'), 7);
    assert.equal(r.rowAfter.get('w'), 2);
    assert.ok(!r.rowAfter.has('x') && !r.rowAfter.has('y'));
    assert.equal(r.lastRowAfter, 8);
  }],
  ['appended rows also shift when deletes run last', () => {
    const r = planBatch(base({ dirtyKeys: ['n', 'x'], rendered: R({ n: ['n'] }), rowOf: R({ x: 3 }) }));
    assert.equal(r.rowAfter.get('n'), 10);
  }],
  ['created and deleted in one cycle writes nothing', () => {
    const r = planBatch(base({ dirtyKeys: ['ghost'] }));
    assert.deepEqual(r.plan, { updates: [], appends: [], lastRow: 10, deletes: [], protectedColumns: [] });
    assert.deepEqual(r.noopKeys, ['ghost']);
  }],
  ['deleted and re-created in one cycle updates in place', () => {
    const r = planBatch(base({ dirtyKeys: ['a'], rendered: R({ a: ['a', 'again'] }), rowOf: R({ a: 5 }) }));
    assert.equal(r.plan.updates.length, 1);
    assert.deepEqual([r.plan.appends, r.plan.deletes], [[], []]);
  }],
  ['protected columns are left out of updates, and the runs skip them', () => {
    const r = planBatch(base({ dirtyKeys: ['a'], rendered: R({ a: ['k', 'v', 'FORMULA', 'z'] }), rowOf: R({ a: 2 }), protectedColumns: [2] }));
    assert.deepEqual(r.plan.updates[0].values, ['k', 'v', 'z']);
    assert.deepEqual(updateRuns(r.plan.updates[0].values, [2]), [{ startCol: 0, values: ['k', 'v'] }, { startCol: 3, values: ['z'] }]);
    assert.deepEqual(updateRuns(['k', 'v'], []), [{ startCol: 0, values: ['k', 'v'] }]);
    assert.deepEqual(updateRuns(['k', 'v', 'z'], [0, 3]), [{ startCol: 1, values: ['k', 'v'] }, { startCol: 4, values: ['z'] }]);
  }],
  ['maxRows defers the operations beyond it', () => {
    const rendered = R({ a: ['a'], b: ['b'], c: ['c'], d: ['d'], e: ['e'] });
    const r = planBatch(base({ dirtyKeys: ['a', 'b', 'c', 'd', 'e'], rendered, maxRows: 3 }));
    assert.equal(r.plan.appends.length, 3);
    assert.deepEqual(r.deferredKeys, ['d', 'e']);
    assert.ok(!r.rowAfter.has('d'));
  }],
  ['a plan applied to a grid gives the expected rows', () => {
    const grid = [['h'], ['a', '1', 'F1'], ['b', '2', 'F2'], ['c', '3', 'F3']];
    const r = planBatch({ rendered: R({ a: ['a', 'A', 'x'], d: ['d', '4', 'y'] }), dirtyKeys: ['a', 'b', 'd'], rowOf: R({ a: 2, b: 3, c: 4 }), lastRow: 4, protectedColumns: [2], maxRows: 50 });
    assert.deepEqual(applyPlanToGrid(grid, r.plan), [['h'], ['a', 'A', 'F1'], ['c', '3', 'F3'], ['d', '4']]);
  }],
  ['two copies of one key plan one operation', () => {
    const r = planBatch(base({ dirtyKeys: ['a', 'a'], rendered: R({ a: ['a'] }) }));
    assert.equal(r.plan.appends.length, 1);
  }],
]);
