import { budgetVsActual, cashReturns, type BudgetPanel, type ReturnsPanel } from "@/lib/expenseAnalytics/budget";
import { auditFlags, buildInsights, compare, type AuditFlag, type Insight } from "@/lib/expenseAnalytics/insights";
import { buildRows, groupRows, selectRows, summarize } from "@/lib/expenseAnalytics/model";
import { comparisonRange, type ComparisonMode, type DateRange } from "@/lib/expenseAnalytics/periods";
import type { ExpenseScope } from "@/lib/expenseAnalytics/access";
import type { DataQuality, GroupBy, GroupNode, ReportFilters, ReportInput, Scope, ReceiptRow } from "@/lib/expenseAnalytics/types";

type Summary = ReturnType<typeof summarize>;
type Measure = "totalCentavos" | "gasCentavos" | "tollCentavos" | "miscCentavos";
const MEASURES: Measure[] = ["totalCentavos", "gasCentavos", "tollCentavos", "miscCentavos"];

export interface ReportModel {
  generatedAt: string;
  filters: ReportFilters;
  comparison: { mode: ComparisonMode; range: DateRange | null };
  summary: Summary;
  pending: Summary;
  rejected: Summary;
  previous: Summary | null;
  compare: Partial<Record<Measure, { change: number; pct: number | null }>>;
  groups: Record<GroupBy, GroupNode[]>;
  receipts: ReceiptRow[];
  excludedMissingDate: number;
  budget: BudgetPanel;
  returns: ReturnsPanel;
  insights: Insight[];
  audit: AuditFlag[];
  /** Only populated for a Superadmin. */
  quality?: DataQuality;
}

/** The one server-side report model shared by the dashboard, shared views and exports. */
export function buildReport(args: {
  input: ReportInput;
  filters: ReportFilters;
  scope: ExpenseScope;
  today: string;
  comparison: ComparisonMode;
  customRange?: DateRange;
  isSuperAdmin: boolean;
  now?: Date;
}): ReportModel {
  const scope: Scope = args.scope === "ALL" ? "ALL" : args.scope.departmentIds;
  // Requested departments are intersected with scope before anything is aggregated.
  let departmentIds = args.filters.departmentIds;
  if (scope !== "ALL") {
    departmentIds = departmentIds.length ? departmentIds.filter((d) => scope.includes(d)) : scope;
    if (!departmentIds.length) departmentIds = [-1]; // nothing in scope was requested
  }
  const f: ReportFilters = { ...args.filters, departmentIds };
  const { rows, quality } = buildRows(args.input, scope);
  const sel = selectRows(rows, f);
  const summary = summarize(sel.approved);

  const prevRange = comparisonRange(f.range, args.comparison, args.today, args.customRange);
  const prevSel = prevRange ? selectRows(rows, { ...f, range: prevRange }) : null;
  const previous = prevSel ? summarize(prevSel.approved) : null;
  const cmp: ReportModel["compare"] = {};
  if (previous) for (const m of MEASURES) cmp[m] = compare(summary[m], previous[m]);

  const budget = budgetVsActual(args.input, f, scope);
  const returns = cashReturns(args.input, f, scope);
  const receiptsOf = (id: string) => {
    const ids = new Set(args.input.liquidations.filter((l) => l.liquidationId === id || (l.controlNo || "").trim() === id).map((l) => l.liquidationId));
    return args.input.receipts.filter((r) => ids.has(r.liquidationId)).map((r) => r.receiptItemId);
  };
  return {
    generatedAt: (args.now ?? new Date()).toISOString(),
    filters: f,
    comparison: { mode: args.comparison, range: prevRange },
    summary,
    pending: summarize(sel.pending),
    rejected: summarize(sel.rejected),
    previous,
    compare: cmp,
    groups: {
      EMPLOYEE: groupRows(sel.approved, "EMPLOYEE"),
      CATEGORY: groupRows(sel.approved, "CATEGORY"),
      MONTH: groupRows(sel.approved, "MONTH", f.basis).sort((a, b) => a.key.localeCompare(b.key)),
      FTI: groupRows(sel.approved, "FTI"),
    },
    receipts: sel.approved,
    excludedMissingDate: sel.excludedMissingDate,
    budget,
    returns,
    insights: buildInsights({ current: sel.approved, baseline: prevSel ? prevSel.approved : null, budget, returns, liquidationReceipts: receiptsOf }),
    audit: auditFlags(sel.approved),
    quality: args.isSuperAdmin ? quality : undefined,
  };
}
