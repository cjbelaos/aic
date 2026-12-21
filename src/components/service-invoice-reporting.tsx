"use client";

import { useState } from "react";
import { Download, ChevronDown } from "lucide-react";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { PAYMENT_LABELS } from "@/lib/serviceInvoiceTracking";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import type { InvoiceGroup, ServiceInvoiceSummaryReport } from "@/lib/serviceInvoiceSummary";

const groups: { key: InvoiceGroup; label: string }[] = [
  { key: "active", label: "Created" },
  { key: "cancelled", label: "Cancelled" },
  { key: "draft", label: "Draft" },
  { key: "void", label: "Void" },
];
const money = (value: number) => value.toLocaleString("en-PH", { style: "currency", currency: "PHP" });
const plainMoney = (value: number) => value.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const NOTE = "Invoice values describe recorded invoices, not payments received. Created does not mean paid.";
const ALL_LABEL = "All statuses (includes cancelled, draft and void)";
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const manilaStamp = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const manilaStampLong = () => new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" }).format(new Date());

/** Real date for Excel so the column sorts and filters as dates; falls back to the original text. */
const toDate = (text: string): Date | string => {
  if (!text) return "";
  const t = Date.parse(text.length === 10 ? `${text}T00:00:00Z` : text);
  return Number.isNaN(t) ? text : new Date(t);
};
/** Timestamp shifted so Excel shows the Philippine wall-clock time. */
const toManilaDateTime = (text: string): Date | string => {
  const t = Date.parse(text);
  return Number.isNaN(t) ? text : new Date(t + MANILA_OFFSET_MS);
};

const download = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = filename; link.click();
  URL.revokeObjectURL(url);
};

type PdfColumn = { label: string; x: number; w: number; align?: "left" | "right" };
type PdfRow = { cells: string[]; bold?: boolean; note?: string };

export default function ServiceInvoiceReporting({ report, filters, loading, showSummary, invoiceKind = "service" }: { invoiceKind?: "service" | "sales"; report: ServiceInvoiceSummaryReport; filters: string[]; loading: boolean; showSummary: boolean }) {
  const title = invoiceKind === "sales" ? "Sales Invoice Summary" : "Service Invoice Summary";
  const baseName = () => `${invoiceKind}-invoices_${report.period === "all" ? "all-dates" : `${report.startDate}_to_${report.endDate}`}_${manilaStamp()}`;
  const [exporting, setExporting] = useState(false);
  const empty = !report.invoices.length;

  const exportExcel = async () => {
    if (!report) return;
    setExporting(true);
    try {
      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      workbook.creator = "AIC Operations";
      workbook.title = title;
      workbook.created = new Date();
      const MONEY = "#,##0.00";
      const styleHeader = (row: import("exceljs").Row, rightFrom: number[] = []) => {
        row.font = { bold: true };
        row.eachCell((cell, col) => {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F3F5" } };
          cell.border = { bottom: { style: "thin", color: { argb: "FF8A94A6" } } };
          if (rightFrom.includes(col)) cell.alignment = { horizontal: "right" };
        });
      };
      const section = (sheet: import("exceljs").Worksheet, labels: string[], numericCols: number[]) => {
        sheet.addRow([]);
        styleHeader(sheet.addRow(labels), numericCols);
      };
      const money2 = (sheet: import("exceljs").Worksheet, cols: number[]) => {
        for (const col of cols) sheet.getColumn(col).numFmt = MONEY;
      };

      // Summary
      const summary = workbook.addWorksheet("Summary");
      summary.addRow([title]).font = { bold: true, size: 14 };
      summary.addRow([`Generated ${manilaStampLong()} (Philippine time)`]);
      summary.addRow([NOTE]);
      summary.addRow([]);
      styleHeader(summary.addRow(["Invoice status", "Count", "Invoice value (PHP)"]), [2, 3]);
      for (const { key, label } of groups) summary.addRow([label, report.totals[key].count, report.totals[key].amount]);
      const allRow = summary.addRow([ALL_LABEL, report.overall.count, report.overall.amount]);
      allRow.font = { bold: true };
      section(summary, ["Payment status (Created invoices only)", "Count"], [2]);
      for (const [key, label] of Object.entries(PAYMENT_LABELS)) summary.addRow([label, report.paymentTotals[key as keyof typeof PAYMENT_LABELS].count]);
      section(summary, ["Scanned copy", "Count", "Invoice value (PHP)"], [2, 3]);
      for (const key of ["scanned", "not_scanned"] as const) summary.addRow([key === "scanned" ? "Scanned" : "Not scanned", report.scannedTotals[key].count, report.scannedTotals[key].amount]);
      summary.getColumn(1).width = 52; summary.getColumn(2).width = 12; summary.getColumn(3).width = 22;
      summary.getColumn(3).numFmt = MONEY;
      summary.getColumn(2).alignment = { horizontal: "right" };

      // Invoices
      const invoices = workbook.addWorksheet("Invoices");
      styleHeader(invoices.addRow(["Invoice No.", "Created (PH date)", "Created (PH time)", "Invoice date", "Customer", "Status", "Amount (PHP)", "Category", "Payment status", "Scanned copy", "Cancellation / void reason"]), [7]);
      for (const row of report.invoices) invoices.addRow([row.invoiceNo, toDate(row.createdDate), toManilaDateTime(row.createdAt), toDate(row.invoiceDate), row.customer, row.status, row.amount, row.category, PAYMENT_LABELS[row.paymentStatus], row.scannedStatus === "scanned" ? "Scanned" : "Not scanned", row.statusReason]);
      [16, 16, 19, 14, 36, 12, 18, 24, 20, 14, 40].forEach((w, i) => { invoices.getColumn(i + 1).width = w; });
      invoices.getColumn(2).numFmt = "yyyy-mm-dd"; invoices.getColumn(3).numFmt = "yyyy-mm-dd hh:mm"; invoices.getColumn(4).numFmt = "yyyy-mm-dd";
      money2(invoices, [7]);
      invoices.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 11 } };

      // Customers
      const customers = workbook.addWorksheet("Customers");
      styleHeader(customers.addRow(["Customer", "Created count", "Created invoice value", "Cancelled count", "Cancelled amount", "Draft count", "Draft amount", "Void count", "Void amount", "Total count", "Total amount"]), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      for (const row of report.customers) customers.addRow([row.customer, row.active.count, row.active.amount, row.cancelled.count, row.cancelled.amount, row.draft.count, row.draft.amount, row.void.count, row.void.amount, row.total.count, row.total.amount]);
      customers.columns.forEach((column, index) => { column.width = index === 0 ? 36 : 20; });
      money2(customers, [3, 5, 7, 9, 11]);
      customers.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 11 } };

      // Categories
      const categories = workbook.addWorksheet("Categories");
      styleHeader(categories.addRow(["Category", "Count", "Invoice value (PHP)"]), [2, 3]);
      for (const row of report.categories) categories.addRow([row.category, row.count, row.amount]);
      categories.getColumn(1).width = 36; categories.getColumn(2).width = 12; categories.getColumn(3).width = 24;
      money2(categories, [3]);

      // Filters
      const filterSheet = workbook.addWorksheet("Filters");
      styleHeader(filterSheet.addRow(["Filter applied to this export"]));
      for (const filter of filters) filterSheet.addRow([filter]);
      filterSheet.getColumn(1).width = 100;

      for (const sheet of workbook.worksheets) if (sheet.name !== "Summary") sheet.views = [{ state: "frozen", ySplit: 1 }];
      const buffer = await workbook.xlsx.writeBuffer();
      const filename = `${baseName()}.xlsx`;
      download(new Blob([buffer as BlobPart], { type: XLSX_TYPE }), filename);
      toast.success(`Saved ${filename}`);
    } catch (error) { toast.error(error instanceof Error ? `Excel export failed: ${error.message}` : "Excel export failed. Try again, or narrow the filters if it keeps failing."); }
    finally { setExporting(false); }
  };

  const exportPdf = async () => {
    if (!report) return;
    setExporting(true);
    try {
      const { jsPDF } = await import("jspdf");
      const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const filename = `${baseName()}.pdf`;
      pdf.setProperties({ title, subject: "Filtered invoices", creator: "AIC Operations" });
      const LEFT = 14, RIGHT = pdf.internal.pageSize.getWidth() - 14, BOTTOM = pdf.internal.pageSize.getHeight() - 16;
      const INK: [number, number, number] = [30, 30, 30], MUTED: [number, number, number] = [95, 95, 95], RULE: [number, number, number] = [205, 205, 205], FILL: [number, number, number] = [240, 240, 240];
      let y = 18;
      const ink = (rgb: [number, number, number] = INK) => pdf.setTextColor(rgb[0], rgb[1], rgb[2]);
      const ensure = (height: number, redraw?: () => void) => { if (y + height > BOTTOM) { pdf.addPage(); y = 18; redraw?.(); } };
      const text = (value: string, size: number, opts: { bold?: boolean; color?: [number, number, number]; gap?: number } = {}) => {
        pdf.setFont("helvetica", opts.bold ? "bold" : "normal"); pdf.setFontSize(size); ink(opts.color);
        for (const part of pdf.splitTextToSize(value, RIGHT - LEFT) as string[]) { ensure(size * 0.5); pdf.text(part, LEFT, y); y += size * 0.5 + 1; }
        y += opts.gap ?? 0;
      };
      const heading = (value: string) => { ensure(18); y += 5; text(value, 12, { bold: true, gap: 1 }); };
      const cellText = (value: string, col: PdfColumn) => col.align === "right" ? [value] : (pdf.splitTextToSize(value, col.w - 2) as string[]);
      const table = (columns: PdfColumn[], rows: PdfRow[]) => {
        const drawHeader = () => {
          pdf.setFillColor(FILL[0], FILL[1], FILL[2]); pdf.rect(LEFT, y - 4, RIGHT - LEFT, 6.5, "F");
          pdf.setFont("helvetica", "bold"); pdf.setFontSize(8); ink();
          for (const col of columns) pdf.text(col.label, col.align === "right" ? col.x + col.w : col.x, y, col.align === "right" ? { align: "right" } : undefined);
          y += 4.5;
        };
        ensure(16); drawHeader();
        for (const row of rows) {
          const lines = row.cells.map((cell, i) => cellText(cell, columns[i]));
          const height = Math.max(1, ...lines.map((part) => part.length)) * 4 + 2.2 + (row.note ? 4 : 0);
          ensure(height, drawHeader);
          pdf.setFont("helvetica", row.bold ? "bold" : "normal"); pdf.setFontSize(8); ink();
          lines.forEach((part, i) => { const col = columns[i]; part.forEach((l, n) => pdf.text(l, col.align === "right" ? col.x + col.w : col.x, y + n * 4, col.align === "right" ? { align: "right" } : undefined)); });
          let rowBottom = y + Math.max(1, ...lines.map((part) => part.length)) * 4 - 1;
          if (row.note) { pdf.setFont("helvetica", "italic"); ink(MUTED); pdf.text(row.note, columns[0].x, rowBottom + 3); rowBottom += 4; ink(); }
          pdf.setDrawColor(RULE[0], RULE[1], RULE[2]); pdf.setLineWidth(0.15); pdf.line(LEFT, rowBottom + 1, RIGHT, rowBottom + 1);
          y = rowBottom + 3.2;
        }
      };

      text(title, 18, { bold: true, gap: 1 });
      text(`Generated ${manilaStampLong()} (Philippine time)`, 9, { color: MUTED });
      text(NOTE, 9, { color: MUTED, gap: 2 });
      for (const filter of filters) text(filter, 9, { color: MUTED });

      heading("Invoice status");
      const statusCols: PdfColumn[] = [{ label: "Status", x: LEFT, w: 110 }, { label: "Invoices", x: 126, w: 30, align: "right" }, { label: "Invoice value (PHP)", x: 160, w: 50, align: "right" }];
      table(statusCols, [...groups.map(({ key, label }) => ({ cells: [label, String(report.totals[key].count), plainMoney(report.totals[key].amount)] })), { cells: [ALL_LABEL, String(report.overall.count), plainMoney(report.overall.amount)], bold: true }]);

      heading("Payment status (Created invoices only)");
      table([{ label: "Payment", x: LEFT, w: 110 }, { label: "Invoices", x: 126, w: 30, align: "right" }], Object.entries(PAYMENT_LABELS).map(([key, label]) => ({ cells: [label, String(report.paymentTotals[key as keyof typeof PAYMENT_LABELS].count)] })));

      heading("Scanned copy");
      table(statusCols.map((c, i) => (i === 0 ? { ...c, label: "Scan status" } : c)), (["scanned", "not_scanned"] as const).map((key) => ({ cells: [key === "scanned" ? "Scanned" : "Not scanned", String(report.scannedTotals[key].count), plainMoney(report.scannedTotals[key].amount)] })));

      heading("Categories");
      table(statusCols.map((c, i) => (i === 0 ? { ...c, label: "Category" } : c)), report.categories.map((item) => ({ cells: [item.category, String(item.count), plainMoney(item.amount)] })));

      heading("Customer breakdown (count / value in PHP)");
      const customerCols: PdfColumn[] = [{ label: "Customer", x: LEFT, w: 72 }, ...["Created", "Cancelled", "Draft", "Void", "Total"].map((label, i) => ({ label, x: 90 + i * 38, w: i === 4 ? 40 : 36, align: "right" as const }))];
      table(customerCols, report.customers.map((item) => ({ cells: [item.customer, ...[item.active, item.cancelled, item.draft, item.void, item.total].map((t) => `${t.count} / ${plainMoney(t.amount)}`)] })));

      heading("Invoices");
      const invoiceCols: PdfColumn[] = [
        { label: "Invoice", x: LEFT, w: 24 }, { label: "Created", x: 38, w: 22 }, { label: "Invoice date", x: 60, w: 22 }, { label: "Customer", x: 82, w: 58 },
        { label: "Status", x: 140, w: 20 }, { label: "Payment", x: 160, w: 34 }, { label: "Category", x: 194, w: 32 }, { label: "Scan", x: 226, w: 22 }, { label: "Amount (PHP)", x: 248, w: RIGHT - 248, align: "right" },
      ];
      table(invoiceCols, report.invoices.map((item) => ({ cells: [item.invoiceNo, item.createdDate, item.invoiceDate, item.customer, item.status, PAYMENT_LABELS[item.paymentStatus], item.category, item.scannedStatus === "scanned" ? "Scanned" : "Not scanned", plainMoney(item.amount)], note: item.statusReason ? `Reason: ${item.statusReason}` : undefined })));

      const pages = pdf.getNumberOfPages();
      for (let page = 1; page <= pages; page++) {
        pdf.setPage(page); pdf.setFont("helvetica", "normal"); pdf.setFontSize(8); ink(MUTED);
        pdf.text(`${title} · generated ${manilaStampLong()}`, LEFT, pdf.internal.pageSize.getHeight() - 8);
        pdf.text(`Page ${page} of ${pages}`, RIGHT, pdf.internal.pageSize.getHeight() - 8, { align: "right" });
      }
      pdf.save(filename);
      toast.success(`Saved ${filename}`);
    } catch (error) { toast.error(error instanceof Error ? `PDF export failed: ${error.message}` : "PDF export failed. Try again, or narrow the filters if it keeps failing."); }
    finally { setExporting(false); }
  };

  if (!showSummary) return <DropdownMenu><span title={empty && !loading ? "No invoices match the current filters" : undefined}><DropdownMenuTrigger asChild><Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" disabled={exporting || loading || empty}><Download className="h-3.5 w-3.5" />{exporting ? "Exporting..." : "Export"}<ChevronDown className="h-3.5 w-3.5" /></Button></DropdownMenuTrigger></span><DropdownMenuContent align="start"><DropdownMenuItem onSelect={() => void exportExcel()}>Excel workbook (.xlsx)</DropdownMenuItem><DropdownMenuItem onSelect={() => void exportPdf()}>PDF report (landscape)</DropdownMenuItem></DropdownMenuContent></DropdownMenu>;

  return <div className="space-y-6">
    {showSummary && loading && <p role="status">Loading summary...</p>}
    {showSummary && !loading && <><p className="text-sm text-muted-foreground">Invoice values below describe recorded invoices, not payments received. Creation dates use Philippine time.</p><h2 className="text-lg font-semibold">Invoice status</h2><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">{groups.map(({ key, label }) => <Card key={key}><CardHeader className="pb-2"><CardTitle className="text-sm">{label}</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{report.totals[key].count}</p><p className="text-sm text-muted-foreground">{money(report.totals[key].amount)}</p></CardContent></Card>)}<Card><CardHeader className="pb-2"><CardTitle className="text-sm">All statuses</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{report.overall.count}</p><p className="text-sm text-muted-foreground">{money(report.overall.amount)}</p></CardContent></Card></div>
      <section className="space-y-3"><h2 className="text-lg font-semibold">Payment status</h2><p className="text-sm text-muted-foreground">Counts of Created invoices only, based on their payment labels. Created does not mean paid.</p><div className="grid gap-3 sm:grid-cols-3">{Object.entries(PAYMENT_LABELS).map(([key,label]) => <Card key={key}><CardHeader><CardTitle className="text-sm">{label}</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{report.paymentTotals[key as keyof typeof PAYMENT_LABELS].count}</p></CardContent></Card>)}</div></section>
      <section className="space-y-3"><h2 className="text-lg font-semibold">Scanned copies</h2><div className="grid gap-3 sm:grid-cols-2">{(["scanned","not_scanned"] as const).map(key => <Card key={key}><CardHeader><CardTitle className="text-sm">{key === "scanned" ? "Scanned" : "Not scanned"}</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{report.scannedTotals[key].count}</p><p className="text-sm text-muted-foreground">Invoice value: {money(report.scannedTotals[key].amount)}</p></CardContent></Card>)}</div></section>
      <section><h2 className="text-lg font-semibold">By category</h2><Table><TableHeader><TableRow><TableHead>Category</TableHead><TableHead>Count</TableHead><TableHead>Invoice value</TableHead></TableRow></TableHeader><TableBody>{report.categories.map(item => <TableRow key={item.category}><TableCell>{item.category}</TableCell><TableCell>{item.count}</TableCell><TableCell>{money(item.amount)}</TableCell></TableRow>)}</TableBody></Table></section>
      <section className="space-y-2"><h2 className="text-lg font-semibold">By customer</h2><div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Customer</TableHead>{groups.map(({ key, label }) => <TableHead key={key}>{label}</TableHead>)}<TableHead>All statuses</TableHead></TableRow></TableHeader><TableBody>{report.customers.map((customer) => <TableRow key={customer.customer}><TableCell>{customer.customer}</TableCell>{groups.map(({ key }) => <TableCell key={key}>{customer[key].count}<span className="block text-xs text-muted-foreground">{money(customer[key].amount)}</span></TableCell>)}<TableCell>{customer.total.count}<span className="block text-xs text-muted-foreground">{money(customer.total.amount)}</span></TableCell></TableRow>)}</TableBody></Table></div>{report.customers.length === 0 && <p className="text-sm text-muted-foreground">No invoices match the selected filters.</p>}</section>
      <section className="space-y-2"><h2 className="text-lg font-semibold">Invoices</h2><div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Invoice No.</TableHead><TableHead>Created (PH)</TableHead><TableHead>Invoice date</TableHead><TableHead>Customer</TableHead><TableHead>Status</TableHead><TableHead>Payment</TableHead><TableHead>Scanned copy</TableHead><TableHead>Category</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader><TableBody>{report.invoices.map((invoice) => <TableRow key={invoice.invoiceNo}><TableCell>{invoice.invoiceNo}</TableCell><TableCell>{invoice.createdDate}</TableCell><TableCell>{invoice.invoiceDate}</TableCell><TableCell>{invoice.customer}</TableCell><TableCell>{invoice.status}{invoice.statusReason && <span className="block text-xs">{invoice.statusReason}</span>}</TableCell><TableCell>{PAYMENT_LABELS[invoice.paymentStatus]}</TableCell><TableCell>{invoice.scannedStatus === "scanned" ? "Scanned" : "Not scanned"}</TableCell><TableCell>{invoice.category}</TableCell><TableCell className="text-right">{money(invoice.amount)}</TableCell></TableRow>)}</TableBody></Table></div></section></>}
  </div>;
}
