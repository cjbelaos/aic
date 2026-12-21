import ExcelJS from "exceljs";
import type { Cell, ExportTable } from "@/lib/expenseAnalytics/exportTables";

export interface ExportMeta {
  title: string;
  generatedAt: string;
  filterLines: string[];
  logo?: Buffer;
  trend?: { label: string; centavos: number }[];
}

/** Text that a spreadsheet could read as a formula is stored with a leading apostrophe-style guard. */
export function safeText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

const PESO_FORMAT = '"₱"#,##0.00';

function put(cell: ExcelJS.Cell, type: string, value: Cell) {
  if (value === null) { cell.value = "N/A"; return; }
  if (type === "peso" && typeof value === "number") { cell.value = value / 100; cell.numFmt = PESO_FORMAT; return; }
  if (type === "pct" && typeof value === "number") { cell.value = value / 100; cell.numFmt = "0.0%"; return; }
  if (type === "int" && typeof value === "number") { cell.value = value; return; }
  cell.value = typeof value === "number" ? value : safeText(String(value));
}

export async function renderXlsx(tables: ExportTable[], meta: ExportMeta): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date(meta.generatedAt);
  const logoId = meta.logo ? workbook.addImage({ buffer: meta.logo as unknown as ExcelJS.Buffer, extension: "png" }) : null;
  for (const table of tables) {
    const sheet = workbook.addWorksheet(table.sheet);
    const lead: string[] = [meta.title, ...meta.filterLines, ...table.notes];
    lead.forEach((line, i) => {
      const cell = sheet.getCell(i + 1, 1);
      cell.value = safeText(line);
      if (i === 0) cell.font = { bold: true, size: 13 };
    });
    if (logoId !== null) sheet.addImage(logoId, { tl: { col: Math.max(table.columns.length - 1, 2), row: 0 }, ext: { width: 60, height: 46 } });
    const headerRow = lead.length + 2;
    table.columns.forEach((c, i) => {
      const cell = sheet.getCell(headerRow, i + 1);
      cell.value = c.header;
      cell.font = { bold: true };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEEEEEE" } };
      sheet.getColumn(i + 1).width = c.width;
    });
    table.rows.forEach((row, r) => row.forEach((value, c) => put(sheet.getCell(headerRow + 1 + r, c + 1), table.columns[c].type, value)));
    if (table.totals) {
      const at = headerRow + table.rows.length + 1;
      table.totals.forEach((value, c) => {
        const cell = sheet.getCell(at, c + 1);
        put(cell, table.columns[c]?.type ?? "text", value);
        cell.font = { bold: true };
      });
    }
    sheet.views = [{ state: "frozen", ySplit: headerRow }];
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
