import type { HistoryRow } from "@/lib/inventory/domain";
import type { ProductRow } from "@/lib/inventory/pivot";

const TYPE_LABEL: Record<string, string> = {
  OPENING: "Opening count",
  RECEIVED: "Received",
  RETURN: "Customer return",
  ADJUSTMENT: "Adjustment",
  TRANSFER_OUT: "Transfer out",
  TRANSFER_IN: "Transfer in",
  RELEASE: "Release",
  DR: "Delivery",
};

const STATUS_LABEL: Record<string, string> = { active: "Counted", void: "Voided", pending_approval: "Pending approval" };

/** Downloads every stock movement (entries, transfers and deliveries) as an Excel file. */
export async function exportStockMovements(
  rows: HistoryRow[],
  names: {
    warehouse: (id: string) => string;
    product: (id: string) => { code: string; name: string };
  },
  scope: { warehouse: string },
) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Stock Movements");
  sheet.addRow(["Date", "Warehouse", "Product Code", "Product", "Type", "Qty", "Status", "Document", "Reference No.", "Note", "Entered By"]);
  for (const row of rows) {
    const product = names.product(row.productId);
    sheet.addRow([
      row.date,
      names.warehouse(row.warehouseId),
      product.code,
      product.name,
      TYPE_LABEL[row.type] ?? row.type,
      row.qty,
      STATUS_LABEL[row.status] ?? row.status,
      row.source.label,
      row.source.kind === "DR" ? "" : row.referenceNo,
      row.note,
      row.by,
    ]);
  }
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(sheet.rowCount, 1), column: sheet.columnCount } };
  sheet.columns.forEach((column) => { column.width = 18; });
  sheet.getColumn(4).width = 45;
  sheet.getColumn(6).numFmt = "#,##0.####";
  sheet.getColumn(10).width = 50;

  const details = workbook.addWorksheet("Export Details");
  details.addRows([
    ["Warehouse", scope.warehouse],
    ["Movement count", rows.length],
    ["Exported (Asia/Manila)", new Date().toLocaleString("en-PH", { timeZone: "Asia/Manila" })],
    ["Note", "Only Counted rows change stock. Voided entries and pending deliveries are listed for the record."],
  ]);
  details.getColumn(1).width = 26;
  details.getColumn(2).width = 90;

  const buffer = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `stock-movements-${new Date().toISOString().split("T")[0]}.xlsx`;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/**
 * Downloads the stock on hand currently shown (after filters) as an Excel file:
 * one row per product, on hand per warehouse. Uncounted warehouses are left blank.
 */
export async function exportStockOnHand(
  products: ProductRow[],
  warehouses: { warehouseId: string; name: string }[],
  scope: { warehouse: string; filters: string },
) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Stock on Hand");
  const single = warehouses.length === 1;
  sheet.addRow([
    "Product Code",
    "Product",
    "Category",
    ...warehouses.map((w) => w.name),
    ...(single ? ["Safety Stock"] : []),
    single ? "Available" : "Total On Hand",
    ...(single ? [] : ["Total Available"]),
  ]);
  for (const p of products) {
    const counted = (id: string) => Boolean(p.cells[id]?.openingDate);
    const any = warehouses.some((w) => counted(w.warehouseId));
    const cell = p.cells[warehouses[0]?.warehouseId ?? ""];
    sheet.addRow([
      p.productCode,
      p.productName,
      p.categoryName,
      ...warehouses.map((w) => (counted(w.warehouseId) ? p.cells[w.warehouseId]!.onHand : null)),
      ...(single ? [cell?.safetyStock ?? null] : []),
      single ? (any ? cell!.available : null) : (any ? p.totalOnHand : null),
      ...(single ? [] : [any ? p.totalAvailable : null]),
    ]);
  }
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1, xSplit: 2 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(sheet.rowCount, 1), column: sheet.columnCount } };
  sheet.columns.forEach((column) => { column.width = 16; });
  sheet.getColumn(2).width = 45;
  sheet.getColumn(3).width = 22;
  for (let c = 4; c <= sheet.columnCount; c++) sheet.getColumn(c).numFmt = "#,##0.####";

  const details = workbook.addWorksheet("Export Details");
  details.addRows([
    ["Warehouse", scope.warehouse],
    ["Filters", scope.filters],
    ["Product count", products.length],
    ["Exported (Asia/Manila)", new Date().toLocaleString("en-PH", { timeZone: "Asia/Manila" })],
    ["Note", "Blank cells mean the product has not been counted at that warehouse. Totals add counted warehouses only."],
  ]);
  details.getColumn(1).width = 26;
  details.getColumn(2).width = 90;

  const buffer = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `stock-on-hand-${new Date().toISOString().split("T")[0]}.xlsx`;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
