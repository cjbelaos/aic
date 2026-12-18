import { createHash } from "node:crypto";
import { isPostgresBackend } from "@/lib/db/postgres";
import { getDatabaseSpreadsheetId } from "@/lib/googleSheets";
import { readSalesOrders, readSalesOrderItemsAll } from "@/lib/salesOrders/repository";
import type { SalesOrder, SalesOrderItem } from "@/types/salesOrder";
import type { ProformaInvoice } from "@/types/proformaInvoice";
import { assertWithinOrderTotal, defaultProformaItems, priceProformaItems, ProformaError } from "./domain";
import { buildProformaMigration } from "./migration";
import { PROFORMA_HEADERS, PROFORMA_TAB, proformaFromRow, proformaToRow, readProformaRawRows, withProformaLock, writeProforma } from "./repository";
import { readProformaSource } from "./tracker";

const normalize = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function planImport(rows: unknown[][], existing: ProformaInvoice[], orders: SalesOrder[], lines: SalesOrderItem[]) {
  const ready: ProformaInvoice[] = [];
  const pending: string[] = [];
  // Reuse historical numbering rules, but never identify an invoice by row position.
  const candidates = rows.flatMap((row, index) => {
    const [invoice] = buildProformaMigration([[], row], [], [], "").imports;
    if (!invoice) return [];
    invoice.sourceRow = index + 1;
    invoice.id = "tracker-" + invoice.invoiceNo;
    return [invoice];
  });
  for (const invoice of candidates) {
    const { sourceInvoiceNo, trNo, companyName, totalAmount, invoiceNo } = invoice;
    const hold = (reason: string) => pending.push(sourceInvoiceNo + " · " + companyName + " · " + reason);
    const found = existing.find(i => i.invoiceNo === invoiceNo);
    if (found) {
      if (found.trNo !== trNo || found.totalAmount !== totalAmount || normalize(found.companyName) !== normalize(companyName)) hold("Number already used with different details");
      continue;
    }
    if (existing.some(i => i.id === invoice.id) || candidates.filter(i => i.invoiceNo === invoiceNo).length !== 1) {
      hold("Conflicting invoice number"); continue;
    }
    if (!companyName || !invoice.date || totalAmount <= 0 || !rows[invoice.sourceRow - 1][6]) {
      hold("Missing customer, date, description or amount"); continue;
    }
    const matches = orders.filter(o => trNo && (o.legacyTrackerNo === trNo || Number(o.salesOrderNo.split("-").pop()) === Number(trNo)));
    const [order] = matches;
    const description = invoice.items[0].productName;
    if (order) {
      if (matches.length !== 1 || normalize(order.customerNameSnapshot) !== normalize(companyName) ||
          ["DRAFT", "ON_HOLD", "CANCELLED"].includes(order.orderStatus)) {
        hold("Check Sales Order or customer"); continue;
      }
      const source = lines.filter(i => i.salesOrderId === order.salesOrderId);
      const rate = Number(description.match(/(\d+(?:\.\d+)?)\s*%/)?.[1] ?? 100) / 100;
      try {
        const items = defaultProformaItems(source).map(item => ({ ...item, unitPrice: Math.round(item.unitPrice * rate * 100) / 100 }));
        invoice.items = priceProformaItems(items, source);
      } catch (error) {
        if (!(error instanceof ProformaError)) throw error;
        hold(error.message); continue;
      }
      if (rate > 1 || Math.round(invoice.items.reduce((sum, i) => sum + i.amount, 0) * 100) !== Math.round(totalAmount * 100)) {
        hold("Order lines do not reconcile to tracker amount"); continue;
      }
      invoice.salesOrderId = order.salesOrderId;
      invoice.salesOrderNo = order.salesOrderNo;
      invoice.customerId = order.customerId;
      invoice.poNo = order.customerPONo;
      invoice.address ||= order.billingAddressSnapshot;
      invoice.tin ||= order.customerTINSnapshot;
      invoice.notes = description;
      invoice.importIssue = "";
      try {
        assertWithinOrderTotal(order, invoice, [...existing, ...ready]);
      } catch (error) {
        if (!(error instanceof ProformaError)) throw error;
        hold(error.message); continue;
      }
    }
    const drafts = existing.filter(i => i.status === "DRAFT" && (
      (invoice.salesOrderId && i.salesOrderId === invoice.salesOrderId) ||
      (trNo && i.trNo === trNo) ||
      (!i.salesOrderId && normalize(i.companyName) === normalize(companyName) && i.totalAmount === totalAmount)
    ));
    const [draft] = drafts;
    if (draft) {
      if (drafts.length !== 1 || !order || draft.salesOrderId !== order.salesOrderId ||
          draft.invoiceNo || draft.totalAmount !== totalAmount || draft.items.length !== invoice.items.length ||
          normalize(draft.companyName) !== normalize(companyName) || draft.date !== invoice.date ||
          draft.items.some((item, index) => {
            const line = invoice.items[index];
            return item.salesOrderItemId !== line.salesOrderItemId || item.amount !== line.amount || item.quantity !== line.quantity ||
              item.unitPrice !== line.unitPrice || item.discountAmount !== line.discountAmount;
          }) || candidates.some(i => i !== invoice && i.trNo === trNo && !existing.some(e => e.invoiceNo === i.invoiceNo))) {
        hold("Review possible draft match"); continue;
      }
      ready.push({ ...draft, invoiceNo, sourceInvoiceNo, sourceRow: invoice.sourceRow, trNo,
        date: invoice.date, status: "ISSUED", version: draft.version + 1,
        remarks: [draft.remarks, invoice.remarks].filter(Boolean).join("\n") });
    } else ready.push(invoice);
  }
  return { ready, pending };
}

export async function importTracker(actor: string, token?: string) {
  async function run() {
    const [source, raw, orders, lines, spreadsheetId] = await Promise.all([
      readProformaSource(), readProformaRawRows(), readSalesOrders(), readSalesOrderItemsAll(), getDatabaseSpreadsheetId()
    ]);
    if (source.spreadsheetId === spreadsheetId || PROFORMA_HEADERS.some((h,i) => raw[0]?.[i] !== h))
      throw new ProformaError("Check the proforma database configuration.");
    const existing = raw.slice(1).filter(row => row[0]).map(proformaFromRow);
    const { ready, pending } = planImport(source.rows, existing, orders, lines);
    const fingerprint = createHash("sha256").update(JSON.stringify([spreadsheetId, raw, ready, pending])).digest("hex");
    const summary = ready.map(i => ({
      number: i.sourceInvoiceNo, customer: i.companyName, amount: i.totalAmount, date: i.date,
      action: i.version > 1 ? "Issue draft" : "Create", order: i.salesOrderNo || "Tracker description only",
      items: i.items.map(line => line.quantity + " × " + line.productName + " · ₱" + line.amount.toLocaleString("en-PH"))
    }));
    if (token !== undefined) {
      if (token !== fingerprint || !ready.length) throw new ProformaError("Refresh the import preview before continuing.", 409);
      let next = raw.length + 1;
      const now = new Date().toISOString();
      const data = ready.map(i => {
        const index = raw.findIndex(row => row[0] === i.id);
        const target = index < 0 ? next++ : index + 1;
        if (index >= 0 && raw[index][3] !== "DRAFT") throw new ProformaError("Invoice already exists.");
        const values = proformaToRow({ ...i, updatedBy: actor, updatedAt: now,
          createdBy: index < 0 ? actor : i.createdBy, createdAt: i.createdAt || now });
        return { range: PROFORMA_TAB + "!A" + target + ":AB" + target, values: [values] };
      });
      if (isPostgresBackend()) {
        // Staging saves the imported records in the database; the live tracker is only read.
        for (const i of ready) {
          const index = raw.findIndex(row => row[0] === i.id);
          if (index >= 0 && raw[index][3] !== "DRAFT") throw new ProformaError("Invoice already exists.");
          await writeProforma({ ...i, updatedBy: actor, updatedAt: now, createdBy: index < 0 ? actor : i.createdBy, createdAt: i.createdAt || now });
        }
        return { token: fingerprint, ready: summary, pending };
      }
      await source.sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data } });
    }
    return { token: fingerprint, ready: summary, pending };
  }
  return token === undefined ? run() : withProformaLock(run);
}
