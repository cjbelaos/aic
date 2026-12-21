import "server-only";
import { getAllLiquidations, getAllReceiptItems } from "@/lib/liquidationSheets";
import { getAllFTIRequests } from "@/lib/ftiSheets";
import { getAllMiscellaneous } from "@/lib/miscellaneousSheets";
import { getUsers } from "@/lib/userSheets";
import { getDepartments } from "@/lib/departmentSheets";
import { getPositions } from "@/lib/positionSheets";
import { isSuperAdmin } from "@/lib/auth/superAdmin";
import { resolveExpenseScope, type ExpenseScope } from "@/lib/expenseAnalytics/access";
import type { ReportInput } from "@/lib/expenseAnalytics/types";
import type { SessionUser } from "@/types/user";

export async function getExpenseScope(session: SessionUser): Promise<ExpenseScope | null> {
  if (isSuperAdmin(session)) return "ALL";
  const positions = await getPositions();
  const title = positions.find((p) => p.positionId === session.positionId)?.positionTitle ?? "";
  return resolveExpenseScope({ superAdmin: false, positionTitle: title, departmentId: session.departmentId });
}

/** Reads through the application's existing readers only. */
export async function loadReportInput(): Promise<ReportInput> {
  const [liquidations, receipts, misc, users, ftiRequests] = await Promise.all([
    getAllLiquidations(), getAllReceiptItems(), getAllMiscellaneous(), getUsers(), getAllFTIRequests(),
  ]);
  return {
    liquidations, receipts, misc, ftiRequests,
    users: users.map((u) => ({ userId: u.userId, fullName: u.fullName, departmentId: u.departmentId, active: u.active })),
  };
}

export async function listScopeDepartments(scope: ExpenseScope) {
  const all = await getDepartments();
  return scope === "ALL" ? all : all.filter((d) => scope.departmentIds.includes(d.departmentId));
}
