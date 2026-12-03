import { releaseExportRows, type FilteredRelease, type ReleaseNames } from "@/lib/inventory/releaseReport";

/** Downloads the filtered releases (one row per item) and their totals per product. */
export async function exportStockReleases(rows: FilteredRelease[], names: ReleaseNames): Promise<void> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const data = releaseExportRows(rows, names);
  const addSheet = (title: string, values: (string | number)[][], widths: number[]) => {
    const sheet = workbook.addWorksheet(title);
    sheet.addRows(values);
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: values.length, column: widths.length } };
    widths.forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
  };
  addSheet("Releases", data.releases, [12, 18, 24, 22, 38, 8, 28, 14, 20, 45, 10, 8, 40]);
  addSheet("Item totals", data.totals, [20, 45, 12, 8]);

  const buffer = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `stock-releases-${new Date().toISOString().split("T")[0]}.xlsx`;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
