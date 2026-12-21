/** Pure scope rule. Unknown positions are denied. Server-owned: never import from a client component. */
export type ExpenseScope = "ALL" | { departmentIds: number[] };

const EXECUTIVE_TITLES = new Set([
  "ceo", "cfo", "coo",
  "chief executive officer", "chief financial officer", "chief operating officer",
]);

const normalize = (value: string) => value.trim().toLowerCase().replace(/[\s-]+/g, " ");

/** Proposed mapping (confirm against AIC positions): Superadmin and executives see all; Managers see their department. Only the exact title "Manager" matches (like isAfterSalesManager); "Assistant Manager" and similar are denied. */
export function resolveExpenseScope(args: {
  superAdmin: boolean;
  positionTitle: string;
  departmentId: number;
}): ExpenseScope | null {
  if (args.superAdmin) return "ALL";
  const title = normalize(args.positionTitle || "");
  if (EXECUTIVE_TITLES.has(title)) return "ALL";
  if (title === "manager") return { departmentIds: [args.departmentId] };
  return null;
}
