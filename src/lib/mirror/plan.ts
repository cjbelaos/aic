/**
 * Pure planning of one tab's batch for the Sheets mirror (no I/O).
 * Updates and appends use the row numbers as they are before the batch; deletes run last, bottom-up,
 * so every number stays valid. `rowAfter` is where each remaining record sits once the batch is applied.
 */
export interface BatchPlan {
  /** `values` leaves out the protected columns: write each run of unprotected cells with `updateRuns`. */
  updates: { row: number; values: string[] }[];
  /** Full-width rows, written below `lastRow` in order. */
  appends: string[][];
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
    plan: { updates, appends, deletes, protectedColumns: [...protectedColumns] },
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
