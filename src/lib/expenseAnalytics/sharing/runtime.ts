import { randomUUID } from "node:crypto";
import { isSuperAdminUserId } from "@/lib/auth/superAdmin";
import { getPositions } from "@/lib/positionSheets";
import { getUsers } from "@/lib/userSheets";
import { resolveExpenseScope, type ExpenseScope } from "@/lib/expenseAnalytics/access";
import { loadReportInput } from "@/lib/expenseAnalytics/load";
import { pgShareRepository } from "@/lib/expenseAnalytics/sharing/pgRepository";
import type { ShareDeps } from "@/lib/expenseAnalytics/sharing/service";
import { manilaToday } from "@/lib/liquidation-returns";

/** The creator's scope as of now. A deactivated or missing user has none, so their links stop working. */
export async function scopeForUserId(userId: string): Promise<ExpenseScope | null> {
  const user = (await getUsers()).find((u) => u.userId === userId);
  if (!user || !user.active) return null;
  const positions = await getPositions();
  const title = positions.find((p) => p.positionId === user.positionId)?.positionTitle ?? "";
  return resolveExpenseScope({ superAdmin: isSuperAdminUserId(user.userId), positionTitle: title, departmentId: user.departmentId });
}

export function shareDeps(): ShareDeps {
  return {
    repo: pgShareRepository,
    now: () => new Date(),
    creatorScope: scopeForUserId,
    loadInput: loadReportInput,
    today: () => manilaToday(),
    newId: () => randomUUID(),
  };
}
