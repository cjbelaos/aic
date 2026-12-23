/**
 * Expense liquidation feature types.
 *
 * Database schema (two Google Sheets tabs in GOOGLE_SHEET_ID_DATABASE):
 *   Liquidations : LiquidationId | ControlNo | UserId | TotalAmount | Status
 *   ReceiptItems : ReceiptItemId | LiquidationId | Date | Description | Category | Amount | ReceiptImageUrl
 *
 * ControlNo links the liquidation to an FTI (Field Travel Itinerary) request.
 * When a ControlNo exists, TotalAmountRequested is taken from the FTI's
 * TotalAmount. When there is no ControlNo ("Other" liquidation), the
 * TotalAmountRequested is entered manually.
 *
 * Status lifecycle mirrors FTI: SAVED (items being added) → SUBMITTED (sent
 * for approval) → APPROVED / REQUESTED_FOR_CHANGE / REJECTED.
 */

export const RECEIPT_CATEGORIES = [
  "Meal",
  "Fare",
  "Materials",
  "Fuel",
  "Hotel",
  "Others",
] as const;

export type ReceiptCategory = (typeof RECEIPT_CATEGORIES)[number];

export type LiquidationStatus =
  | "SAVED"
  | "SUBMITTED"
  | "APPROVED"
  | "REQUESTED_FOR_CHANGE"
  | "REJECTED";

/**
 * Returns true when the submitter can withdraw (unsubmit) the request
 * themselves - i.e. it has been sent but no approver has acted yet.
 * Admins can force-withdraw even after an approver has acted.
 */
export function canWithdrawStatus(status: string): boolean {
  const upper = status.toUpperCase();
  return upper === 'SUBMITTED';
}


/** Parent row in the `Liquidations` sheet. */
/**
 * Why the owner can't reopen an auto-approved liquidation to edit it, or null
 * when they can. Auto-approval (the requester's "no approval needed" setting)
 * stores the requester as the approver; any other approval stays locked, and
 * so does one whose cash return is already recorded.
 */
export function getReopenSelfApprovedBlockReason(liquidation: {
  status: string;
  userId: string;
  approvedByUserId?: string;
  returnDate?: string;
  returnUpdatedAt?: string;
}): string | null {
  if ((liquidation.status || "").toUpperCase() !== "APPROVED") return "Only an approved liquidation can be reopened.";
  if (!liquidation.userId || liquidation.approvedByUserId !== liquidation.userId) {
    return "Only a liquidation that was auto-approved can be reopened by its owner.";
  }
  if (liquidation.returnDate || liquidation.returnUpdatedAt) {
    return "A cash return is already recorded on this liquidation, so it can't be reopened.";
  }
  return null;
}

export interface Liquidation {
  liquidationId: string;
  /** Links the liquidation to an FTI request (e.g. CTRL-20260812...). Empty for "Other" liquidations. */
  controlNo: string;
  userId: string;
  totalAmount: number;
  /**
   * The total amount being requested for liquidation. Auto-filled from the
   * FTI request's TotalAmount when a ControlNo exists; manually entered when
   * the liquidation has no ControlNo.
   */
  totalAmountRequested?: number;
  status: LiquidationStatus | string;
  /** Auto-assigned approver when submitted (mirrors FTI). */
  approvedByUserId?: string;
  approvedByName?: string;
  approvedBySignatureUrl?: string;
  approvedDate?: string;
  approvalComment?: string;
  /** Cash return metadata is independent of approval (Liquidations P:T). */
  returnDate?: string;
  returnEvidenceFileId?: string;
  returnEvidenceName?: string;
  returnUpdatedBy?: string;
  returnUpdatedAt?: string;
  /** Capabilities computed by the server, never trusted for authorization. */
  canViewReturn?: boolean;
  canRecordReturn?: boolean;
  canEditReferences?: boolean;
  /** Position allows deciding Non-VAT receipts; still needs approval rights. */
  canConfirmNonVat?: boolean;
  /** Legacy FTI cash advance could not be resolved; never imply no return is due. */
  returnAmountUnavailable?: boolean;
  // ── Audit columns (appended at the end of the Liquidations sheet) ──
  createdBy?: string;
  createdAt?: string;
  updatedBy?: string;
  updatedAt?: string;
}

export interface DocumentReferences {
  siNumber?: string;
  siDate?: string;
  drNumber?: string;
  drDate?: string;
  crNumber?: string;
  crDate?: string;
  bsNumber?: string;
  bsDate?: string;
  orNumber?: string;
  orDate?: string;
  othersDate?: string;
}
export interface VendorInformation {
  refNo?: string;
  tin?: string;
  supplierName?: string;
  address?: string;
}
export interface AccountingTaxFields {
  checkNo?: string;
  cvNo?: string;
  particulars?: string;
  grossAmount?: number;
  vat?: number;
  ewt?: number;
}

/** Child row in the `ReceiptItems` sheet. */
export interface ReceiptItem
  extends DocumentReferences, VendorInformation, AccountingTaxFields {
  receiptItemId: string;
  liquidationId: string;
  date: string;
  description: string;
  category: ReceiptCategory | string;
  amount: number;
  receiptImageUrl: string;
  /** Parent liquidation's FTI ControlNo (column AG); blank for "Other". Server-owned. */
  ftiControlNo?: string;
  /** Technician confirmed the receipt carries no reference number (column AH). */
  noReceiptNumber?: boolean;
  /** Why the technician recorded no VAT (column AI). */
  nonVatReason?: string;
  /** Manager confirmation of a Non-VAT receipt (columns AJ:AK). Server-owned. */
  nonVatConfirmedBy?: string;
  nonVatConfirmedAt?: string;
  // ── Audit columns (appended at the end of the ReceiptItems sheet) ──
  createdBy?: string;
  createdAt?: string;
  updatedBy?: string;
  updatedAt?: string;
}

/** Fields Admin/CFO may change on an approved receipt. */
export interface ReferenceEdit {
  receiptItemId: string;
  date: string;
  siNumber: string;
  bsNumber: string;
  orNumber: string;
  drNumber: string;
  crNumber: string;
  refNo: string;
  checkNo: string;
  cvNo: string;
  tin: string;
  supplierName: string;
  address: string;
  vatApplied: boolean;
}

/** A single line item supplied by the client before IDs / URLs are assigned. */
export interface ReceiptItemInput
  extends DocumentReferences, VendorInformation, AccountingTaxFields {
  date: string;
  description: string;
  category: string;
  amount: number;
  /** Public file URL returned by the upload endpoint, if a receipt photo was attached. */
  receiptImageUrl?: string;
  noReceiptNumber?: boolean;
  nonVatReason?: string;
  /** Client-only proxy URL (/api/images/drive/{fileId}) used for thumbnail previews. */
  receiptPreviewUrl?: string;
  /** Client-only flag: true when the uploaded receipt is an image (else PDF). */
  receiptIsImage?: boolean;
}

/** Payload accepted by POST /api/liquidations. */
export interface NewLiquidationInput {
  /** The authenticated user's ID (set server-side from the session). */
  userId: string;
  /** The FTI ControlNo this liquidation is linked to. Empty for "Other" liquidations. */
  controlNo: string;
  items: ReceiptItemInput[];
}

/** Liquidation joined with its receipt items. */
export interface LiquidationFull extends Liquidation {
  items: ReceiptItem[];
  /** Resolved full name of the requester (populated server-side for admin/BOD views). */
  requesterName?: string;
  /** Resolved department ID of the requester (populated server-side for admin filtering). */
  requesterDepartmentId?: number;
}
