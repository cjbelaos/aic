import { dbQuery } from "@/lib/db/postgres";
import { SHEET_COLUMNS } from "@/lib/db/sheetColumns.generated";
import { mirrorTab } from "@/lib/mirror/registry";

/**
 * Renders database rows as the text the Sheets API gave the app (FORMATTED_VALUE), reusing the SQL in
 * SHEET_COLUMNS that the Sheets-compatible reads already use. Cells come back as text, in sheet column order.
 */
function selectList(tab: string): string {
  const def = SHEET_COLUMNS[tab];
  const key = mirrorTab(tab).keyColumn;
  const cells = def.headers.map((header, index) => `${def.columns[header] ?? def.columns[`#${index}`] ?? "''"} as c${index}`);
  return `${key}::text as k, ${cells.join(", ")}`;
}

/** Google refuses a cell over 50,000 characters, which would block the whole tab: cut long text the same way everywhere. */
export const MAX_CELL_CHARS = 49000;
function toValues(row: Record<string, unknown>, width: number): string[] {
  return Array.from({ length: width }, (_, i) => String(row[`c${i}`] ?? "").slice(0, MAX_CELL_CHARS));
}

export async function renderRows(tab: string, keys: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!keys.length) return out;
  const { table, keyColumn } = mirrorTab(tab);
  const width = SHEET_COLUMNS[tab].headers.length;
  const rows = await dbQuery<Record<string, unknown>>(`select ${selectList(tab)} from ${table} where ${keyColumn}::text = any($1::text[])`, [keys]);
  for (const row of rows) out.set(String(row.k), toValues(row, width));
  return out;
}

export async function renderAll(tab: string): Promise<{ key: string; values: string[] }[]> {
  const { table, keyColumn } = mirrorTab(tab);
  const def = SHEET_COLUMNS[tab];
  const order = ["source_row nulls last", ...(def.pk === null ? ["line_no"] : []), keyColumn];
  const rows = await dbQuery<Record<string, unknown>>(`select ${selectList(tab)} from ${table} order by ${order.join(", ")}`);
  return rows.map((row) => ({ key: String(row.k), values: toValues(row, def.headers.length) }));
}
