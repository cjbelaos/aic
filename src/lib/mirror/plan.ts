/**
 * Pure planning of one tab's batch for the Sheets mirror (no I/O).
 * Updates and appends use the row numbers as they are before the batch; deletes run last, bottom-up,
 * so every number stays valid. `rowAfter` is where each remaining record sits once the batch is applied.
 */
export interface BatchPlan {
  /** `values` leaves out the protected columns: write each run of unprotected cells with `updateRuns`. */
  updates: { row: number; values: string[] }[];
  /** Full-width rows, written in order on the rows below `lastRow`. */
  appends: string[][];
  /** The last row in use before the batch. */
  lastRow: number;
  /** Row numbers, largest first. */
  deletes: number[];
  protectedColumns: number[];
}

export interface PlanInput {
  rendered: Map<string, string[]>;
  dirtyKeys: string[];
  rowOf: Map<string, number>;
  lastRow: number;
  protectedColumns: number[];
  maxRows: number;
}

export interface PlanResult {
  plan: BatchPlan;
  rowAfter: Map<string, number>;
  lastRowAfter: number;
  /** Keys left dirty for a later cycle (more than `maxRows` operations). */
  deferredKeys: string[];
  /** Dirty keys that needed no write (created and deleted in one cycle). */
  noopKeys: string[];
}

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function planBatch(input: PlanInput): PlanResult {
  const { rendered, rowOf, protectedColumns, maxRows } = input;
  const skip = new Set(protectedColumns);
  const updates: BatchPlan["updates"] = [];
  const appendKeys: string[] = [];
  const appends: string[][] = [];
  const deletedRows: number[] = [];
  const deletedKeys = new Set<string>();
  const deferredKeys: string[] = [];
  const noopKeys: string[] = [];
  let operations = 0;

  for (const key of [...new Set(input.dirtyKeys)].sort(byKey)) {
    const values = rendered.get(key);
    const row = rowOf.get(key);
    if (!values && row === undefined) { noopKeys.push(key); continue; }
    if (operations >= maxRows) { deferredKeys.push(key); continue; }
    operations++;
    if (values && row !== undefined) updates.push({ row, values: values.filter((_, i) => !skip.has(i)) });
    else if (values) { appendKeys.push(key); appends.push(values); }
    else { deletedRows.push(row as number); deletedKeys.add(key); }
  }

  const deletes = [...deletedRows].sort((a, b) => b - a);
  const shift = (row: number) => row - deletes.filter((d) => d < row).length;
  const rowAfter = new Map<string, number>();
  for (const [key, row] of rowOf) if (!deletedKeys.has(key)) rowAfter.set(key, shift(row));
  appendKeys.forEach((key, i) => rowAfter.set(key, shift(input.lastRow + 1 + i)));

  return {
    plan: { updates, appends, lastRow: input.lastRow, deletes, protectedColumns: [...protectedColumns] },
    rowAfter,
    lastRowAfter: input.lastRow + appends.length - deletes.length,
    deferredKeys,
    noopKeys,
  };
}

/** Splits an update's values (protected cells already left out) into runs: start column (0-based) and cells. */
export function updateRuns(values: string[], protectedColumns: number[]): { startCol: number; values: string[] }[] {
  const skip = new Set(protectedColumns);
  const runs: { startCol: number; values: string[] }[] = [];
  let source = 0;
  for (let col = 0; source < values.length; col++) {
    if (skip.has(col)) continue;
    const last = runs[runs.length - 1];
    if (last && last.startCol + last.values.length === col) last.values.push(values[source]);
    else runs.push({ startCol: col, values: [values[source]] });
    source++;
  }
  return runs;
}

/** Applies a plan to an in-memory grid (rows are 1-based; `grid[0]` is row 1). Used by the test double. */
export function applyPlanToGrid(grid: string[][], plan: BatchPlan): string[][] {
  const out = grid.map((row) => [...row]);
  const put = (row: number, startCol: number, cells: string[]) => {
    while (out.length < row) out.push([]);
    const target = out[row - 1];
    while (target.length < startCol) target.push("");
    cells.forEach((cell, i) => { target[startCol + i] = cell; });
  };
  for (const update of plan.updates) for (const run of updateRuns(update.values, plan.protectedColumns)) put(update.row, run.startCol, run.values);
  plan.appends.forEach((values, i) => {
    const kept = values.filter((_, col) => !plan.protectedColumns.includes(col));
    for (const run of updateRuns(kept, plan.protectedColumns)) put(plan.lastRow + 1 + i, run.startCol, run.values);
  });
  for (const row of plan.deletes) out.splice(row - 1, 1);
  return out;
}
