// PostgreSQL side of inactive-product replacement. The planner (classify.ts) works on Sheets-shaped rows
// and "row numbers", so reads reuse the same row shapes, and a row number is resolved back to the record's key
// at write time (rows are ordered exactly as sheetRows orders them). Each cell is changed only if it still holds
// the value the plan read, so a record changed or removed since the preview is never overwritten.

import { txQuery } from "@/lib/db/postgres";
import { SHEET_COLUMNS } from "@/lib/db/sheetColumns.generated";
import { sheetRows } from "@/lib/db/sheetRows";
import type { CellEdit } from "./types";

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const AUDIT_COLUMNS = new Set(["created_at", "created_by", "updated_at", "updated_by"]);
const columnIndex = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

function spec(tab: string) {
  const found = SHEET_COLUMNS[tab];
  if (!found) throw new Error(`Tab "${tab}" is not mapped to PostgreSQL.`);
  return found;
}
const keyOf = (tab: string) => quote(spec(tab).pk ?? "id");

/** Every row of a tab as Sheets-style cells, in sheet order (row 2 first). */
export async function readTabRowsPg(tab: string): Promise<string[][]> {
  const s = spec(tab);
  return sheetRows(s.table, s.headers.map((header, i) => s.columns[header] ?? s.columns[`#${i}`] ?? "''"));
}

/**
 * Applies the planned cell changes inside the open transaction. A cell that no longer holds the planned old value
 * (or whose row is gone) throws, so the whole replacement is undone. With `skipChanged` (bulk rename) such an edit is
 * returned instead, and names are compared as the app stores them: trimmed, inner spaces collapsed, case ignored.
 */
export async function applyCellEditsPg(edits: readonly CellEdit[], options: { skipChanged?: boolean } = {}): Promise<CellEdit[]> {
  const skipped: CellEdit[] = [];
  const keys = new Map<string, string[]>();
  for (const edit of edits) {
    const s = spec(edit.sheet);
    const index = columnIndex(edit.column);
    const header = s.headers[index];
    const target = s.targets[header] ?? s.targets[`#${index}`];
    const read = s.columns[header] ?? s.columns[`#${index}`];
    if (!target || !read) throw new Error(`${edit.sheet} column ${edit.column} cannot be written on PostgreSQL.`);
    // The audit trigger stamps updated_at / updated_by itself, so the planner's stamp edits need no write.
    if (AUDIT_COLUMNS.has(target.column)) continue;
    if (!keys.has(edit.sheet)) keys.set(edit.sheet, (await sheetRows(s.table, [`${keyOf(edit.sheet)}::text`])).map((row) => row[0]));
    const key = keys.get(edit.sheet)![edit.rowNumber - 2];
    if (key === undefined) {
      if (options.skipChanged) { skipped.push(edit); continue; }
      throw new Error(`${edit.sheet} row ${edit.rowNumber} no longer exists. Preview again.`);
    }
    const norm = (expression: string) => `upper(regexp_replace(btrim(${expression}), '\\s+', ' ', 'g'))`;
    const changed = await txQuery<{ k: string }>(
      `update ${s.table} set ${quote(target.column)} = $1::${target.type} where ${keyOf(edit.sheet)}::text = $2 and ${options.skipChanged ? `${norm(`(${read})::text`)} = ${norm("$3::text")}` : `(${read}) = $3`} returning 1 as k`,
      [edit.newValue.trim() === "" ? null : edit.newValue, key, edit.oldValue],
    );
    if (!changed.length) {
      if (options.skipChanged) { skipped.push(edit); continue; }
      throw new Error(`${edit.sheet} row ${edit.rowNumber} changed since the preview. Preview again.`);
    }
  }
  return skipped;
}

export async function deactivateProductPg(productId: string): Promise<void> {
  const changed = await txQuery("update aic.products set status = 'inactive' where product_id = $1 returning 1 as k", [productId]);
  if (!changed.length) throw new Error(`Product ${productId} was not found.`);
}

export async function appendAuditStartPg(replacementId: string, fromProductId: string, toProductId: string, actor: string, startedAt: string): Promise<void> {
  await txQuery(
    "insert into aic.product_replacements (replacement_id, from_product_id, to_product_id, actor, started_at, status, error) values ($1, $2, $3, $4, $5, 'running', null)",
    [replacementId, fromProductId, toProductId, actor, startedAt],
  );
}

export async function appendAuditRowsPg(replacementId: string, edits: readonly CellEdit[], appliedAt: string): Promise<void> {
  if (!edits.length) return;
  const [{ next }] = await txQuery<{ next: number }>("select coalesce(max(line_no), 0) + 1 as next from aic.product_replacement_rows");
  for (const [i, e] of edits.entries()) {
    await txQuery(
      "insert into aic.product_replacement_rows (line_no, replacement_id, sheet_name, row_number, column_name, old_value, new_value, applied_at) values ($1, $2, $3, $4, $5, $6, $7, $8)",
      [Number(next) + i, replacementId, e.sheet, e.rowNumber, e.column, e.oldValue, e.newValue, appliedAt],
    );
  }
}

export async function finishAuditPg(replacementId: string, status: "completed" | "partial", finishedAt: string, error = ""): Promise<void> {
  await txQuery(
    "update aic.product_replacements set finished_at = $2, status = $3, error = nullif($4, '') where replacement_id = $1",
    [replacementId, finishedAt, status, error],
  );
}

/** Records a replacement that was rolled back, outside the rolled-back transaction. */
export async function recordFailedReplacementPg(replacementId: string, fromProductId: string, toProductId: string, actor: string, startedAt: string, error: string): Promise<void> {
  await txQuery(
    "insert into aic.product_replacements (replacement_id, from_product_id, to_product_id, actor, started_at, finished_at, status, error) values ($1, $2, $3, $4, $5, now(), 'failed', $6)",
    [replacementId, fromProductId, toProductId, actor, startedAt, error],
  );
}
