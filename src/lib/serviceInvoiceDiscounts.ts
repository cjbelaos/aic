import { allocateDiscount, defaultDiscount, discountAmount, roundCurrency, type DiscountSettings } from "./discounts.ts";
import type { ServiceInvoiceItem } from "../types/serviceInvoice.ts";
import type { SalesOrder, SalesOrderItem } from "../types/salesOrder.ts";

export interface InvoiceDiscountData {
  sourceVersion?: number;
  discountSettings?: DiscountSettings;
  discountAmount: number;
  itemDiscounts: Array<{ includedInPackage?: boolean; salesOrderItemId?: string; discountSettings?: DiscountSettings; discountAmount: number }>;
}
export function invoiceTotals(invoice: { items: readonly ServiceInvoiceItem[]; discountAmount?: number; invoiceKind?: "service" | "sales"; withholdingApplied?: boolean }) {
  const subtotal = roundCurrency(invoice.items.reduce((sum, item) => sum + (item.includedInPackage ? 0 : item.quantity * item.unitPrice), 0));
  const discount = invoice.discountAmount ?? invoice.items.reduce((sum, item) => sum + (item.includedInPackage ? 0 : item.discountAmount ?? 0), 0);
  const grandTotal = roundCurrency(subtotal - discount);
  const vat = roundCurrency(grandTotal * 12 / 112);
  const amountNetOfVat = roundCurrency(grandTotal - vat);
  // Optional per invoice. Invoices saved before the option existed carry no flag and keep withholding.
  const lessWithholdingTax = invoice.withholdingApplied === false ? 0 : roundCurrency(amountNetOfVat * (invoice.invoiceKind === "sales" ? 0.01 : 0.02));
  return { subtotal, discount, grandTotal, vat, vatableAmount: amountNetOfVat,
    vatableSales: amountNetOfVat, zeroRatedSales: "", vatExemptSales: "",
    totalSalesVatInclusive: grandTotal, lessVat: vat, amountNetOfVat,
    lessDiscount: "-", addVat: vat,
    lessWithholdingTax,
    // Printed "Total Amount Due" = Total Sales - Withholding. Receivables,
    // payments and balances keep using grandTotal (withholding not deducted).
    totalAmountDue: roundCurrency(grandTotal - lessWithholdingTax),
  };
}

/** Linked orders always win over client-supplied discounts. Snapshot for other statuses. */
function resolveInvoiceDiscountInternal(items: readonly ServiceInvoiceItem[], manual?: DiscountSettings, source?: { order: SalesOrder; items: readonly SalesOrderItem[] }, invoiceKind: "service" | "sales" = "service"): InvoiceDiscountData {
  const subtotal = items.reduce((sum, item) => sum + (item.includedInPackage ? 0 : item.quantity * item.unitPrice), 0);
  if (source && invoiceKind === "sales") {
    const active = source.items.filter(item => item.lineStatus === "ACTIVE" && item.priceSource !== "NOT_PRICED" && !item.quotationLineReference.endsWith(":SHIPPING"));
    const itemDiscounts = items.map(item => {
    if (item.includedInPackage) return { discountAmount: 0 };
      if (!item.salesOrderItemId) return { discountAmount: 0 };
      const line = active.find(line => line.salesOrderItemId === item.salesOrderItemId);
      if (!line) throw new Error("The selected Sales Order item is not available for invoicing.");
      const inclusive = line.taxMode === "VAT_EXCLUSIVE" ? 1 + line.taxRate : 1;
      const gross = (line.quantity ?? 0) * (line.unitPrice ?? 0) * inclusive;
      const deduction = gross > 0 ? roundCurrency(line.discountAmount * inclusive * item.quantity * item.unitPrice / gross) : 0;
      return { salesOrderItemId: line.salesOrderItemId, discountSettings: line.discountSettings, discountAmount: deduction };
    });
    return { sourceVersion: source.order.version, discountSettings: source.order.discountSettings ?? defaultDiscount(), discountAmount: roundCurrency(itemDiscounts.reduce((sum, item) => sum + item.discountAmount, 0)), itemDiscounts };
  }
  if (!source) {
    const settings = manual ?? defaultDiscount();
    if (settings.mode !== "OVERALL") throw new Error("Manual service invoices use an overall discount.");
    return { discountSettings: settings, discountAmount: discountAmount(subtotal, settings), itemDiscounts: items.map(() => ({ discountAmount: 0 })) };
  }
  const eligible = source.items.filter(item => item.lineStatus === "ACTIVE" && item.priceSource !== "NOT_PRICED" && !item.quotationLineReference.endsWith(":SHIPPING"));
  const settings = source.order.discountSettings ?? { ...defaultDiscount(), mode: eligible.some(item => item.discountAmount) ? "PER_ITEM" as const : "OVERALL" as const };
  const inclusive = (item: SalesOrderItem) => item.taxMode === "VAT_EXCLUSIVE" ? 1 + item.taxRate : 1;
  const gross = eligible.reduce((sum, item) => sum + (item.quantity ?? 0) * (item.unitPrice ?? 0) * inclusive(item), 0);
  if (settings.mode === "OVERALL") {
    const deduction = eligible.reduce((sum, item) => sum + item.discountAmount * inclusive(item), 0);
    return { sourceVersion: source.order.version, discountSettings: settings, discountAmount: gross > 0 ? roundCurrency(deduction * subtotal / gross) : 0, itemDiscounts: items.map(() => ({ discountAmount: 0 })) };
  }
  const key = (value: string) => value.trim().toUpperCase().replace(/\s+/g, " ");
  const itemDiscounts = items.map(item => {
    if (item.includedInPackage) return { discountAmount: 0 };
    const matches = eligible.filter(line => item.salesOrderItemId ? line.salesOrderItemId === item.salesOrderItemId
      : item.productId ? line.productId === item.productId : key(line.description) === key(item.description));
    if (matches.length !== 1) throw new Error(`Select the matching Sales Order item for "${item.description}" to inherit its discount.`);
    const line = matches[0];
    const lineGross = (line.quantity ?? 0) * (line.unitPrice ?? 0);
    return { salesOrderItemId: line.salesOrderItemId, discountSettings: line.discountSettings ?? defaultDiscount(line.discountAmount), discountAmount: lineGross > 0 ? roundCurrency(line.discountAmount * item.quantity * item.unitPrice / lineGross) : 0 };
  });
  return { sourceVersion: source.order.version, discountSettings: settings, discountAmount: roundCurrency(itemDiscounts.reduce((sum, item) => sum + item.discountAmount, 0)), itemDiscounts };
}

export function resolveInvoiceDiscount(items: readonly ServiceInvoiceItem[], manual?: DiscountSettings, source?: { order: SalesOrder; items: readonly SalesOrderItem[] }, invoiceKind: "service" | "sales" = "service"): InvoiceDiscountData {
  const result = resolveInvoiceDiscountInternal(items, manual, source, invoiceKind);
  return { ...result, itemDiscounts: result.itemDiscounts.map((entry, index) => ({ ...entry, ...(items[index].includedInPackage ? { includedInPackage: true } : {}) })) };
}

export function invoiceDiscountSnapshot(value: unknown): InvoiceDiscountData | undefined {
  if (!value || typeof value !== "object") return undefined;
  return value as InvoiceDiscountData;
}

export function hydrateInvoiceDiscount(items: ServiceInvoiceItem[], snapshot?: InvoiceDiscountData): void {
  if (snapshot) items.forEach((item, index) => Object.assign(item, snapshot.itemDiscounts?.[index]));
}

export function allocateInvoiceDiscounts(source: { order: SalesOrder; items: readonly SalesOrderItem[] }, invoices: readonly { items: ServiceInvoiceItem[]; status?: string; discountData?: InvoiceDiscountData }[], invoiceKind: "service" | "sales" = "service"): InvoiceDiscountData[] {
  const frozen = (invoice: (typeof invoices)[number]) => invoice.status !== undefined && !["draft", "created"].includes(invoice.status);
  const snapshots = invoices.map(invoice => frozen(invoice) ? invoice.discountData ?? { discountAmount: 0, itemDiscounts: [] } : resolveInvoiceDiscount(invoice.items, undefined, source, invoiceKind));
  const mode = source.order.discountSettings?.mode ?? (source.items.some(item => item.discountAmount) ? "PER_ITEM" : "OVERALL");
  if (invoiceKind === "sales" || !snapshots.length || mode !== "OVERALL") return snapshots;
  const eligible = source.items.filter(item => item.lineStatus === "ACTIVE" && item.priceSource !== "NOT_PRICED" && !item.quotationLineReference.endsWith(":SHIPPING"));
  const multiplier = (item: SalesOrderItem) => item.taxMode === "VAT_EXCLUSIVE" ? 1 + item.taxRate : 1;
  const gross = eligible.reduce((sum, item) => sum + (item.quantity ?? 0) * (item.unitPrice ?? 0) * multiplier(item), 0);
  const deduction = eligible.reduce((sum, item) => sum + item.discountAmount * multiplier(item), 0);
  const weights = invoices.map(invoice => invoiceTotals({ items: invoice.items }).subtotal);
  const invoiced = weights.reduce((sum, value) => sum + value, 0);
  // Include the uninvoiced balance in allocation so partial invoices never absorb
  // the entire discount. Largest remainders distribute the last cent exactly.
  const shares = allocateDiscount(deduction, [...weights, Math.max(0, gross - invoiced)]);
  return snapshots.map((snapshot, index) => frozen(invoices[index]) ? snapshot : { ...snapshot, discountAmount: shares[index] });
}
