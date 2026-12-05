import type { ReceiptItem, ReceiptItemInput } from "@/types/liquidation";

export const VAT_DOCUMENT_REFERENCE_MESSAGE =
  "Enter at least one document reference (SI, OR, DR, CR, BS, Check No, CV No, or Ref No) for each receipt with VAT applied.";

export function hasDocumentReference(item: ReceiptItemInput): boolean {
  return [
    item.siNumber,
    item.orNumber,
    item.drNumber,
    item.crNumber,
    item.bsNumber,
    item.checkNo,
    item.cvNo,
    item.refNo,
  ].some((value) => typeof value === "string" && value.trim().length > 0);
}

export function getVatReferenceError(items: ReceiptItemInput[]): string | null {
  const index = items.findIndex(
    (item) => Number(item.vat) > 0 && !hasDocumentReference(item),
  );
  return index === -1
    ? null
    : `Receipt item ${index + 1}: ${VAT_DOCUMENT_REFERENCE_MESSAGE}`;
}

/** Every receipt carries a number, or the technician states it has none. */
export function getReferenceRequiredError(items: ReceiptItemInput[]): string | null {
  for (const [index, item] of items.entries()) {
    if (hasDocumentReference(item)) continue;
    if (Number(item.vat) > 0) return `Receipt item ${index + 1}: A VAT receipt needs a reference number.`;
    if (!item.noReceiptNumber) {
      return `Receipt item ${index + 1}: Enter a reference number (SI, OR, DR, CR, BI, Check No, CV No, or Ref No) or tick "Receipt has no number".`;
    }
  }
  return null;
}

export type VatChoice = "" | "VAT" | "NON_VAT";

/** Only an applied VAT is evidence of a choice; blank may just be the old default. */
export function initialVatChoice(item?: ReceiptItemInput): VatChoice {
  return Number(item?.vat) > 0 ? "VAT" : "";
}

export function getVatChoiceError(choice: VatChoice): string | null {
  return choice ? null : "Choose VAT or Non-VAT for this receipt.";
}

/** What an approver should compare against the receipt image. */
export function getReceiptReviewFlags(item: ReceiptItemInput): Array<"Non-VAT" | "No number"> {
  return [
    ...(Number(item.vat) > 0 ? [] : ["Non-VAT" as const]),
    ...(hasDocumentReference(item) ? [] : ["No number" as const]),
  ];
}

export const NON_VAT_REASONS = [
  "Supplier is not VAT-registered",
  "No official receipt (fare, tip and similar)",
] as const;
/** Stored when Admin/CFO switches VAT off on an approved receipt. */
export const CORRECTED_NON_VAT_REASON = "Corrected by Admin/CFO";

function hasNonVatReason(reason?: string): boolean {
  const value = (reason || "").trim();
  return [...NON_VAT_REASONS, CORRECTED_NON_VAT_REASON].includes(value as typeof NON_VAT_REASONS[number])
    || /^Other:\s*\S/.test(value);
}

export function getNonVatReasonError(items: ReceiptItemInput[]): string | null {
  const index = items.findIndex((item) => !(Number(item.vat) > 0) && !hasNonVatReason(item.nonVatReason));
  return index === -1 ? null : `Receipt item ${index + 1}: Choose why this receipt is Non-VAT.`;
}

export function getVatVendorError(items: ReceiptItemInput[]): string | null {
  for (const [index, item] of items.entries()) {
    const missing = [
      ["Supplier Name", item.supplierName],
      ["Supplier Address", item.address],
      ...(Number(item.vat) > 0 ? [["TIN", item.tin]] : []),
    ].filter(([, value]) => typeof value !== "string" || !value.trim());
    if (missing.length) {
      return `Receipt item ${index + 1}: Enter ${missing.map(([label]) => label).join(", ")}. Supplier Name and Supplier Address are always required; TIN is required when VAT is applied.`;
    }
  }
  return null;
}

/** Receipt Date is authoritative; never mutate it when clearing references. */
export function withReceiptReferenceDates<T extends ReceiptItemInput>(item: T): T {
  const present = (value?: string) => Boolean(value?.trim());
  return {
    ...item,
    siDate: present(item.siNumber) ? item.date : undefined,
    drDate: present(item.drNumber) ? item.date : undefined,
    crDate: present(item.crNumber) ? item.date : undefined,
    bsDate: present(item.bsNumber) ? item.date : undefined,
    orDate: present(item.orNumber) ? item.date : undefined,
    othersDate: [item.refNo, item.checkNo, item.cvNo].some(present) ? item.date : undefined,
  };
}

/** Every required input on every receipt, unchanged legacy ones included. */
export function getIncompleteReceiptError(items: ReceiptItemInput[]): string | null {
  return getVatVendorError(items) || getVatReferenceError(items)
    || getReferenceRequiredError(items) || getNonVatReasonError(items);
}

export function isNonVatConfirmed(item: { nonVatConfirmedBy?: string; nonVatConfirmedAt?: string }): boolean {
  return Boolean(item.nonVatConfirmedBy?.trim() && item.nonVatConfirmedAt?.trim());
}

export function isAwaitingNonVatConfirmation(item: ReceiptItem): boolean {
  return !(Number(item.vat) > 0) && !isNonVatConfirmed(item);
}

export function getApprovalBlockError(items: ReceiptItem[]): string | null {
  const incomplete = getIncompleteReceiptError(items);
  if (incomplete) return incomplete;
  const index = items.findIndex(isAwaitingNonVatConfirmation);
  return index === -1 ? null : `Receipt item ${index + 1}: Non-VAT has not been confirmed by a manager.`;
}
