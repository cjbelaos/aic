import { isExecutivePositionTitle, normalizePositionTitle } from "@/lib/positionUtils";

/**
 * Who may confirm or send back a Non-VAT receipt. Callers must separately check
 * that the user can approve that liquidation.
 */
export function canConfirmNonVat(input: {
  positionTitle: string;
  superAdmin: boolean;
  userId: string;
  ownerId: string;
}): boolean {
  if (input.superAdmin) return true;
  if (input.userId === input.ownerId) return false;
  const title = normalizePositionTitle(input.positionTitle);
  return title === "manager" || isExecutivePositionTitle(title);
}
