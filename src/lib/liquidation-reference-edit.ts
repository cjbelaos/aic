import { hasDocumentReference, withReceiptReferenceDates } from "@/lib/liquidation-validation";
import type { Liquidation, ReceiptItem, ReferenceEdit } from "@/types/liquidation";

const TEXT_FIELDS = [
  "siNumber", "bsNumber", "orNumber", "drNumber", "crNumber", "refNo",
  "checkNo", "cvNo", "tin", "supplierName", "address",
] as const;
const FIELDS: string[] = ["receiptItemId", "date", "vatApplied", ...TEXT_FIELDS];

export function canEditReferences(
  liquidation: Liquidation,
  access: { isAdmin: boolean; isCfo: boolean },
): boolean {
  return (access.isAdmin || access.isCfo) && liquidation.status.toUpperCase() === "APPROVED";
}

function isCalendarDate(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/** Validates client input. Anything outside the editable fields is rejected. */
export function parseReferenceEdits(input: unknown): ReferenceEdit[] {
  if (!Array.isArray(input) || input.length === 0) throw new Error("There are no changes to save.");
  const seen = new Set<string>();
  return input.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("Invalid receipt change.");
    const edit = entry as Record<string, unknown>;
    const locked = Object.keys(edit).find((key) => !FIELDS.includes(key));
    if (locked) throw new Error(`The field "${locked}" cannot be edited here.`);
    if (["receiptItemId", "date", ...TEXT_FIELDS].some((key) => typeof edit[key] !== "string")
      || typeof edit.vatApplied !== "boolean") throw new Error("Invalid receipt change.");
    const id = edit.receiptItemId as string;
    if (!id || seen.has(id)) throw new Error("Invalid or repeated receipt.");
    seen.add(id);
    if (!isCalendarDate(edit.date as string)) throw new Error("Enter a valid receipt date.");
    return edit as unknown as ReferenceEdit;
  });
}

const round2 = (value: number) => Math.round(value * 100) / 100;

export function applyReferenceEdit(item: ReceiptItem, edit: ReferenceEdit): ReceiptItem {
  const next: ReceiptItem = { ...item, date: edit.date };
  for (const field of TEXT_FIELDS) next[field] = edit[field].trim().toUpperCase() || undefined;

  // Money only moves when VAT is switched. Gross is the fixed basis.
  if (edit.vatApplied !== Number(item.vat) > 0) {
    const ewt = item.ewt || 0;
    const gross = item.grossAmount ?? round2(item.amount + (item.vat || 0) + ewt);
    const vat = edit.vatApplied ? round2((gross / 1.12) * 0.12) : 0;
    next.grossAmount = gross;
    next.vat = vat || undefined;
    next.amount = Math.max(0, round2(gross - vat - ewt));
  }

  const hasNumber = hasDocumentReference(next);
  if (Number(next.vat) > 0) {
    if (!next.tin) throw new Error(`Receipt "${item.description}": TIN is required when VAT is applied.`);
    if (!hasNumber) throw new Error(`Receipt "${item.description}": a VAT receipt needs a reference number.`);
  }
  if (hasNumber) next.noReceiptNumber = undefined;
  return withReceiptReferenceDates(next);
}
