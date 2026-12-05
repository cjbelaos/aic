import { isAdminUser } from "@/lib/auth/session";
import { getPositions } from "@/lib/positionSheets";
import { getUserApprovers } from "@/lib/userApproverSheets";
import { getLiquidationReturnAmount } from "@/lib/liquidation-returns";
import { canEditReferences } from "@/lib/liquidation-reference-edit";
import { canConfirmNonVat } from "@/lib/liquidation-non-vat";
import { isSuperAdmin } from "@/lib/auth/superAdmin";
import type { Liquidation } from "@/types/liquidation";
import type { SessionUser } from "@/types/user";

export async function getReturnAccess(session: SessionUser) {
  const [positions, mappings] = await Promise.all([
    getPositions(), getUserApprovers("LIQUIDATION"),
  ]);
  const title = positions.find(p => p.positionId === session.positionId)?.positionTitle
    .trim().toLowerCase().replace(/[\s-]+/g, " ");
  return {
    userId: session.userId,
    isAdmin: isAdminUser(session),
    isCfo: title === "cfo" || title === "chief financial officer",
    positionTitle: title || "",
    isSuperAdmin: isSuperAdmin(session),
    requesterIds: new Set(mappings.filter(m => m.approverUserId === session.userId).map(m => m.requesterUserId)),
  };
}

type ReturnAccess = Awaited<ReturnType<typeof getReturnAccess>>;

const decisionAccess = new Map<string, { expires: number; value: Promise<ReturnAccess> }>();

/** Same lookup, reused for 30 seconds while an approver decides receipts one by one. */
export function getDecisionAccess(session: SessionUser): Promise<ReturnAccess> {
  const key = `${session.userId}:${session.positionId}`;
  const cached = decisionAccess.get(key);
  if (cached && Date.now() < cached.expires) return cached.value;
  const value = getReturnAccess(session);
  decisionAccess.set(key, { expires: Date.now() + 30_000, value });
  value.catch(() => decisionAccess.delete(key));
  return value;
}

export function canViewReturn(liquidation: Liquidation, access: ReturnAccess): boolean {
  return access.isAdmin || access.isCfo || liquidation.userId === access.userId ||
    liquidation.approvedByUserId === access.userId || access.requesterIds.has(liquidation.userId);
}

export function withReturnAccess<T extends Liquidation>(liquidation: T, access: ReturnAccess): T {
  const visible = canViewReturn(liquidation, access);
  const result = { ...liquidation, canViewReturn: visible, canEditReferences: canEditReferences(liquidation, access),
    // Position only; approving this liquidation is checked separately.
    canConfirmNonVat: canConfirmNonVat({ positionTitle: access.positionTitle, superAdmin: access.isSuperAdmin,
      userId: access.userId, ownerId: liquidation.userId }),
    canRecordReturn: !liquidation.returnAmountUnavailable && liquidation.userId === access.userId && liquidation.status.toUpperCase() === "APPROVED" &&
      getLiquidationReturnAmount(liquidation) > 0 };
  if (!visible) {
    delete result.returnDate;
    delete result.returnEvidenceFileId;
    delete result.returnEvidenceName;
    delete result.returnUpdatedBy;
    delete result.returnUpdatedAt;
  }
  return result;
}
