export type FTIStatus =
  | "DRAFT"
  | "SUBMITTED"
  | "APPROVED"
  | "REQUESTED_FOR_CHANGE";

export interface FTIRequest {
  controlNo: string;
  userId: string;
  status: string;
  dateCreated: string;
  ftiFileLink?: string;
  totalAmount?: number;
  approvedByUserId?: string;
  approvedByName?: string;
  approvedBySignatureUrl?: string;
  approvedDate?: string;
  approvalComment?: string;
  pdfStatus?: string;
}

export interface FTIDetails {
  detailId: string;
  controlNo: string;
  date: string;
  itinerary: string;
  description: string;
  km: number;
  fuelPrice: number;
  fuelSubTotal: number;
  tollFee: number;
}

export interface FTILegs {
  legId: string;
  detailId: string;
  controlNo: string;
  originName: string;
  originAddress: string;
  destName: string;
  destAddress: string;
  tollFee: number;
  distanceKm: number;
  segments?: FTISegments[];
}

export interface FTISegments {
  segmentId: string;
  legId: string;
  detailId: string;
  controlNo: string;
  groupName: string;
  entryGate: string;
  exitGate: string;
  tollFee: number;
}

export interface FTIExpenses {
  expenseId: string;
  detailId: string;
  miscCode: string;
  amount: number;
}

export interface FTIRequestSummary extends FTIRequest {
  userName: string;
  totalAmount: number;
}

export interface FTIDetailInput {
  detailId?: string;
  date: string;
  itinerary: string;
  description: string;
  km: number;
  fuelPrice: number;
  fuelSubTotal?: number;
  tollFee: number;
  expenses?: { miscCode: string; amount: number }[];
  legs?: FTILegsInput[];
}

export interface FTILegsInput {
  legId?: string;
  originName: string;
  originAddress: string;
  destName: string;
  destAddress: string;
  tollFee: number;
  distanceKm: number;
  segments?: {
    group: string;
    entry: string;
    exit: string;
    tollFee: number;
  }[];
}

export interface FTIRequestFull extends FTIRequest {
  revision?: string;
  userName: string;
  totalAmount: number;
  canApprove?: boolean;
  details: (FTIDetails & { expenses: FTIExpenses[]; legs: FTILegs[] })[];
}

/** Fuel cost formula: (km / kmPerLiter) × fuel price per liter */
export function computeFuelCost(
  km: number,
  fuelPrice: number,
  kmPerLiter: number = 12,
): number {
  if (kmPerLiter <= 0) kmPerLiter = 12;
  return (km / kmPerLiter) * fuelPrice;
}

export function computeDetailTotal(
  detail: Pick<FTIDetails, "km" | "fuelPrice" | "tollFee" | "fuelSubTotal">,
  expenses: Pick<FTIExpenses, "amount">[] = [],
): number {
  const fuel =
    detail.fuelSubTotal !== undefined
      ? detail.fuelSubTotal
      : computeFuelCost(detail.km, detail.fuelPrice);
  const misc = expenses.reduce((s, e) => s + e.amount, 0);
  return fuel + detail.tollFee + misc;
}

export function isEditableStatus(status: string): boolean {
  const upper = status.toUpperCase();
  return upper === "DRAFT" || upper === "REQUESTED_FOR_CHANGE";
}

/**
 * Returns true when the submitter can withdraw (unsubmit) the request
 * themselves - i.e. it has been sent but no approver has acted yet.
 * Admins can force-withdraw even after an approver has acted.
 */
export function canWithdrawStatus(status: string): boolean {
  const upper = status.toUpperCase();
  return upper === 'SENT' || upper === 'SUBMITTED';
}


/**
 * True for an FTI that was approved by its requester's own "no approval
 * needed" setting (the submit stores the requester as the approver). The
 * requester may reopen such an FTI to edit it; resubmitting approves it again.
 */
export function isSelfApprovedFTI(request: { status: string; userId: string; approvedByUserId?: string }): boolean {
  return (request.status || "").toUpperCase() === "APPROVED"
    && !!request.userId && request.approvedByUserId === request.userId;
}

/** Longest comment an approver can leave when returning an approved FTI. */
export const FTI_RETURN_COMMENT_MAX = 1000;

/**
 * Why an approved FTI can't be returned to its requester, or null when it
 * can. Shared by the API route and the approval screen so both show the same
 * message.
 */
export function getReturnApprovedBlockReason(input: {
  status: string;
  hasLiquidation: boolean;
  comment?: string;
}): string | null {
  if ((input.status || "").toUpperCase() !== "APPROVED") {
    return "Only an approved FTI can be returned to the requester.";
  }
  if (input.hasLiquidation) {
    return "This FTI already has an expense liquidation, so it can't be returned. Remove or settle the liquidation first.";
  }
  if (input.comment !== undefined) {
    const trimmed = input.comment.trim();
    if (!trimmed) return "Please enter a comment so the requester knows what to change.";
    if (trimmed.length > FTI_RETURN_COMMENT_MAX) {
      return `Keep the comment under ${FTI_RETURN_COMMENT_MAX} characters.`;
    }
  }
  return null;
}
