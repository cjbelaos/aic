import { isAdminUser } from "@/lib/auth/session";
import { getPositionById } from "@/lib/positionSheets";
import { isExecutivePositionTitle, normalizePositionTitle } from "@/lib/positionUtils";
import type { SessionUser } from "@/types/user";

export const SCAN_UPLOAD_FORBIDDEN_MESSAGE =
  "Forbidden. Only an Admin, Super Admin or a Manager or above can upload scanned copies.";

/** Position titles that count as "manager or above" (any ...Manager title, or an executive). */
export function isManagerOrAboveTitle(title: string | undefined | null): boolean {
  if (!title) return false;
  return normalizePositionTitle(title).includes("manager") || isExecutivePositionTitle(title);
}

/** Who may upload scanned DR / SI / SR copies: Admin, Super Admin, Manager or above. */
export async function canUploadScans(user: SessionUser): Promise<boolean> {
  if (isAdminUser(user)) return true;
  const position = await getPositionById(user.positionId);
  return isManagerOrAboveTitle(position?.positionTitle);
}
