import { dbQuery, inTransaction, tryExclusive, txQuery } from "@/lib/db/postgres";
import { SHEET_COLUMNS } from "@/lib/db/sheetColumns.generated";
import { mirrorTab, mirrorTabs } from "@/lib/mirror/registry";
import { renderAll } from "@/lib/mirror/render";
import type { BatchPlan } from "@/lib/mirror/plan";
import { columnKind, sheetsIO, type SheetIO } from "@/lib/mirror/io";

/**
 * Reconcile (plan 2026-12-18-sheets-mirror Task 6): read a tab once, compare it with what the database
 * should show, and correct the Sheet with one batch. The Sheet decides where a record sits (matched by its
 * key, or by its content for tabs with no key column); the database decides what the cells say.
 */
export interface ReconcileResult { compared: number; missing: number; extra: number; changed: number; moved: number; fixed: boolean; /** A check only: nothing was written. */ dryRun?: boolean; error?: string }
export interface ReconcileOptions {
  /** Report the differences; write nothing. */ dryRun?: boolean;
  /** Allow deleting a large number of extra rows. */ force?: boolean;
}
/** More extra rows than this (or 10% of the records) are not deleted without `force`: a wrong tab or a moved header would look like this. */
const extraLimit = (records: number) => Math.min(50, Math.max(5, Math.floor(records / 10)));

/** Which header holds the record key on the Sheet, or -1 for a tab without one. */
export function keyIndexOf(tab: string): number {
  const def = SHEET_COLUMNS[tab];
  const { keyColumn } = mirrorTab(tab);
  return def.pk ? def.headers.findIndex((h) => def.targets[h]?.column === keyColumn) : -1;
}

const ACTOR = "system:mirror";
function cleanCells(cells: string[] | undefined, width: number, skip: Set<number>): string[] {
  const out: string[] = [];
  for (let i = 0; i < width; i++) out.push(skip.has(i) ? "" : String(cells?.[i] ?? ""));
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
}
/** Sheets shows a number to about 10 digits while the database keeps all of it (rehearsal: Latitude 14.58339167 against 14.583391670000001). */
const NUMBER_TOLERANCE = 1e-9;
function sameCell(a: string, b: string, numeric: boolean): boolean {
  if (a === b) return true;
  if (!numeric || a === "" || b === "") return false;
  const x = Number(a), y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= NUMBER_TOLERANCE * Math.max(1, Math.abs(x), Math.abs(y));
}
/** Whether two rows (trailing empty cells ignored) hold the same cells; number columns compare as numbers within the display precision, everything else exactly. */
export function sameRow(tab: string, a: string[], b: string[]): boolean {
  const trim = (cells: string[]) => { const out = [...cells]; while (out.length && out[out.length - 1] === "") out.pop(); return out; };
  const left = trim(a), right = trim(b);
  return left.length === right.length && left.every((cell, i) => sameCell(cell, right[i], columnKind(tab, i) === "number"));
}

interface Match {
  /** key -> sheet row (2-based), the first row that holds the record. */
  rows: Map<string, number>;
  /** Sheet rows with content that match no record (or repeat one). */
  extraRows: number[];
}

/** Matches the Sheet's rows to the database records. `placed` is the row map the mirror already holds. */
export function matchSheet(tab: string, sheetRows: string[][], rendered: { key: string; values: string[] }[], placed: Map<string, number>): Match {
  const def = SHEET_COLUMNS[tab];
  const { protectedColumns } = mirrorTab(tab);
  const skip = new Set(protectedColumns);
  const width = def.headers.length;
  const keyIndex = keyIndexOf(tab);
  const rows = new Map<string, number>();
  const extraRows: number[] = [];
  const data = sheetRows.slice(1); // row 2 onward
  const hasContent = (r: number) => cleanCells(data[r - 2], width + 50, new Set()).length > 0;

  if (keyIndex >= 0) {
    const known = new Set(rendered.map((r) => r.key));
    data.forEach((cells, i) => {
      const row = i + 2;
      const key = String(cells?.[keyIndex] ?? "");
      if (known.has(key) && !rows.has(key)) rows.set(key, row);
      else if (hasContent(row)) extraRows.push(row);
    });
    return { rows, extraRows };
  }

  // No key column on the Sheet: match identical rows first, then pair what is left by the row the mirror knew.
  const sign = (cells: string[]) => JSON.stringify(cleanCells(cells, width, skip));
  const bySignature = new Map<string, number[]>();
  data.forEach((cells, i) => { if (hasContent(i + 2)) { const s = sign(cells); bySignature.set(s, [...(bySignature.get(s) ?? []), i + 2]); } });
  const taken = new Set<number>();
  const left: { key: string; values: string[] }[] = [];
  for (const record of rendered) {
    const candidates = bySignature.get(sign(record.values));
    const row = candidates?.shift();
    if (row !== undefined) { rows.set(record.key, row); taken.add(row); } else left.push(record);
  }
  for (const record of left) {
    const row = placed.get(record.key);
    if (row !== undefined && !taken.has(row) && hasContent(row)) { rows.set(record.key, row); taken.add(row); }
  }
  data.forEach((_, i) => { if (!taken.has(i + 2) && hasContent(i + 2)) extraRows.push(i + 2); });
  return { rows, extraRows };
}

async function placedRows(tab: string): Promise<Map<string, number>> {
  return new Map((await dbQuery<{ key: string; row_number: number }>("select key, row_number from aic.mirror_rows where tab = $1", [tab])).map((r) => [r.key, r.row_number]));
}

async function replaceRowMap(tab: string, positions: Map<string, number>) {
  await inTransaction(ACTOR, async () => {
    await txQuery("delete from aic.mirror_rows where tab = $1", [tab]);
    if (positions.size) {
      await txQuery(
        "insert into aic.mirror_rows (tab, key, row_number) select $1, k, r from unnest($2::text[], $3::int[]) as t(k, r)",
        [tab, [...positions.keys()], [...positions.values()]]);
    }
  });
}

function spreadsheetOf(tab: string): string {
  const { spreadsheetEnv } = mirrorTab(tab);
  const id = process.env[spreadsheetEnv];
  if (!id) throw new Error(`${spreadsheetEnv} is not set.`);
  return id;
}

/** Fills the row map from the Sheet as it is now. A record not found in the Sheet is left without a row. */
export async function seedRowMap(tab: string, io: SheetIO = sheetsIO()): Promise<{ matched: number; unmatched: number }> {
  const sheet = await io.readTab(spreadsheetOf(tab), tab);
  const rendered = await renderAll(tab);
  const { rows } = matchSheet(tab, sheet, rendered, await placedRows(tab));
  await replaceRowMap(tab, rows);
  return { matched: rows.size, unmatched: rendered.length - rows.size };
}

/**
 * Decision (Chris, 19 Dec 2026): delivery receipt item rows whose delivery receipt does not exist (left over from
 * the Sheets days) stay on the Sheet. They are not extras, so they are not counted and never deleted.
 */
async function withoutKeptRows(tab: string, sheet: string[][], extraRows: number[]): Promise<number[]> {
  if (tab !== "DeliveryReceiptItems" || !extraRows.length) return extraRows;
  const known = new Set((await dbQuery<{ n: string }>("select dr_number::text as n from aic.delivery_receipts")).map((r) => r.n));
  return extraRows.filter((row) => known.has(String(sheet[row - 1]?.[0] ?? "")));
}

async function reconcileOne(tab: string, io: SheetIO, options: ReconcileOptions = {}): Promise<ReconcileResult> {
  const { protectedColumns } = mirrorTab(tab);
  const skip = new Set(protectedColumns);
  const width = SHEET_COLUMNS[tab].headers.length;
  const sheet = await io.readTab(spreadsheetOf(tab), tab);
  const rendered = await renderAll(tab);
  const placed = await placedRows(tab);
  const matched = matchSheet(tab, sheet, rendered, placed);
  const { rows } = matched;
  const extraRows = await withoutKeptRows(tab, sheet, matched.extraRows);

  const result: ReconcileResult = { compared: rendered.length, missing: 0, extra: extraRows.length, changed: 0, moved: 0, fixed: false };
  const updates: BatchPlan["updates"] = [];
  const appends: string[][] = [];
  const appendKeys: string[] = [];
  for (const record of rendered) {
    const row = rows.get(record.key);
    if (row === undefined) { result.missing++; appends.push(record.values); appendKeys.push(record.key); continue; }
    if (placed.has(record.key) && placed.get(record.key) !== row) result.moved++;
    if (!sameRow(tab, cleanCells(sheet[row - 1], width, skip), cleanCells(record.values, width, skip))) {
      result.changed++;
      updates.push({ row, values: record.values.filter((_, i) => !skip.has(i)) });
    }
  }
  if (options.dryRun) return { ...result, dryRun: true };

  // Too many rows to delete is a sign something is wrong (wrong tab, moved header): repair the rest, keep those rows.
  const tooMany = extraRows.length > extraLimit(rendered.length) && !options.force;
  const deletes = tooMany ? [] : [...extraRows].sort((a, b) => b - a);
  const lastRow = Math.max(1, sheet.length);
  if (updates.length || appends.length || deletes.length) {
    await io.applyBatch(spreadsheetOf(tab), tab, { updates, appends, lastRow, deletes, protectedColumns });
  }

  const shift = (row: number) => row - deletes.filter((d) => d < row).length;
  const positions = new Map<string, number>();
  for (const [key, row] of rows) positions.set(key, shift(row));
  appendKeys.forEach((key, i) => positions.set(key, shift(lastRow + 1 + i)));
  await replaceRowMap(tab, positions);
  if (tooMany) {
    result.error = `${extraRows.length} extra rows are on the Sheet and were not deleted (limit ${extraLimit(rendered.length)}); check them, then reconcile again with "force".`;
    result.fixed = false;
  } else result.fixed = true;
  // A finished reconcile leaves the Sheet and the row map agreeing, so an earlier failure or interrupted write no longer matters.
  await inTransaction(ACTOR, () => txQuery(
    `insert into aic.mirror_state (tab, last_reconcile_at, last_reconcile, last_error, attempts, next_attempt_at) values ($1, now(), $2::jsonb, null, 0, null)
     on conflict (tab) do update set last_reconcile_at = now(), last_reconcile = $2::jsonb, last_error = null, attempts = 0, next_attempt_at = null`, [tab, JSON.stringify(result)]));
  return result;
}

export async function reconcileTab(tab: string, io: SheetIO = sheetsIO(), options: ReconcileOptions = {}): Promise<ReconcileResult> {
  const held = await tryExclusive("aic:mirror", () => reconcileOne(tab, io, options));
  if (!held) throw new Error("A mirror cycle is running; try again in a minute.");
  return held.result;
}

/** `paceMs` waits between tabs: Google allows about 60 reads a minute per account. */
export async function reconcileAll(
  io: SheetIO = sheetsIO(),
  paceMs = 0,
  /** staleHours: only tabs not reconciled for that long. budgetMs: stop starting new tabs after this long; the rest wait for the next call. */
  options: { staleHours?: number; budgetMs?: number } & ReconcileOptions = {},
): Promise<Record<string, ReconcileResult>> {
  const held = await tryExclusive("aic:mirror", async () => {
    const out: Record<string, ReconcileResult> = {};
    const started = Date.now();
    const stale = options.staleHours === undefined ? null : new Set((await dbQuery<{ tab: string }>(
      "select t.tab from unnest($1::text[]) as t(tab) left join aic.mirror_state s on s.tab = t.tab where s.last_reconcile_at is null or s.last_reconcile_at < now() - ($2::int * interval '1 hour')",
      [mirrorTabs().map((t) => t.tab), options.staleHours])).map((r) => r.tab));
    for (const { tab } of mirrorTabs()) {
      if (stale && !stale.has(tab)) continue;
      if (options.budgetMs !== undefined && Date.now() - started > options.budgetMs) break;
      if (paceMs && Object.keys(out).length) await new Promise((resolve) => setTimeout(resolve, paceMs));
      try {
        out[tab] = await reconcileOne(tab, io, { dryRun: options.dryRun, force: options.force });
      } catch (error) {
        const message = String((error as Error)?.message ?? error).slice(0, 500);
        out[tab] = { compared: 0, missing: 0, extra: 0, changed: 0, moved: 0, fixed: false, error: message };
        if (!options.dryRun) await inTransaction(ACTOR, () => txQuery(
          `insert into aic.mirror_state (tab, last_reconcile_at, last_reconcile) values ($1, now(), $2::jsonb)
           on conflict (tab) do update set last_reconcile_at = now(), last_reconcile = $2::jsonb`, [tab, JSON.stringify(out[tab])]));
      }
    }
    return out;
  });
  if (!held) throw new Error("A mirror cycle is running; try again in a minute.");
  return held.result;
}
