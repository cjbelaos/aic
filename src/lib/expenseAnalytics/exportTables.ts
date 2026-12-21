import { groupRows } from "@/lib/expenseAnalytics/model";
import type { ReportModel } from "@/lib/expenseAnalytics/report";
import type { GroupNode, ReceiptRow } from "@/lib/expenseAnalytics/types";

export type SectionId =
  | "EXECUTIVE_SUMMARY" | "EMPLOYEE" | "GAS" | "TOLL" | "MISC_MATRIX" | "TRENDS"
  | "COMPARISON" | "BUDGET" | "RETURNS" | "AUDIT" | "FTI" | "TRANSACTIONS";

/** Spec order and sheet names. */
export const SECTIONS: { id: SectionId; sheet: string }[] = [
  { id: "EXECUTIVE_SUMMARY", sheet: "Executive Summary" },
  { id: "EMPLOYEE", sheet: "Employee Breakdown" },
  { id: "GAS", sheet: "Gas Expenses" },
  { id: "TOLL", sheet: "Toll Expenses" },
  { id: "MISC_MATRIX", sheet: "Miscellaneous Matrix" },
  { id: "TRENDS", sheet: "Monthly Trends" },
  { id: "COMPARISON", sheet: "Period Comparison" },
  { id: "BUDGET", sheet: "Budget vs Actual" },
  { id: "RETURNS", sheet: "Cash Returns" },
  { id: "AUDIT", sheet: "Audit Exceptions" },
  { id: "FTI", sheet: "FTI Breakdown" },
  { id: "TRANSACTIONS", sheet: "Detailed Transactions" },
];

export type ColumnType = "text" | "peso" | "int" | "pct";
export type Cell = string | number | null;
export interface ExportTable {
  id: SectionId;
  sheet: string;
  columns: { header: string; type: ColumnType; width: number }[];
  /** Peso cells hold centavos. `null` renders as N/A. */
  rows: Cell[][];
  totals?: Cell[];
  notes: string[];
}

const BUDGET_NOTE = "Whole liquidations by approval date. Department, employee and source filters apply; category and search do not. Requested funds are not proof of cash disbursement.";
const STATE = { UNRECORDED: "Not recorded", RETURNED: "Returned", UNAVAILABLE: "Unavailable", NOT_APPLICABLE: "Not applicable" } as const;

export function effectiveFilterLines(model: ReportModel): string[] {
  const f = model.filters;
  const lines = [
    `Period: ${f.range.from} to ${f.range.to} (${f.basis.toLowerCase()} date basis)`,
    `Source: ${f.source} · Status: approved · Currency: PHP`,
    f.departmentIds.length ? `Departments: ${f.departmentIds.join(", ")}` : "Departments: all in scope",
  ];
  if (f.employeeIds?.length) lines.push(`Employees: ${f.employeeIds.length} selected`);
  if (f.categories?.length) {
    const names = new Map(model.groups.CATEGORY.map((n) => [n.key, n.label]));
    lines.push(`Categories: ${f.categories.map((c) => names.get(c) ?? c).join(", ")}`);
  }
  if (f.search?.trim()) lines.push(`Description search: ${f.search.trim()}`);
  lines.push(model.comparison.range ? `Compared with: ${model.comparison.range.from} to ${model.comparison.range.to}` : "Comparison: none");
  lines.push(`Generated: ${model.generatedAt}`);
  return lines;
}

const sum = (rows: ReceiptRow[]) => rows.reduce((a, r) => a + r.centavos, 0);
const T = (header: string, width = 16) => ({ header, type: "text" as const, width });
const P = (header: string, width = 16) => ({ header, type: "peso" as const, width });
const N = (header: string, width = 10) => ({ header, type: "int" as const, width });
const PCT = (header: string, width = 10) => ({ header, type: "pct" as const, width });

function nodeTable(id: SectionId, label: string, nodes: GroupNode[], notes: string[] = []): ExportTable {
  return {
    id, sheet: SECTIONS.find((s) => s.id === id)!.sheet,
    columns: [T(label, 34), N("Receipts"), P("Amount")],
    rows: nodes.map((n) => [n.label, n.receiptCount, n.centavos]),
    totals: ["Total", nodes.reduce((a, n) => a + n.receiptCount, 0), nodes.reduce((a, n) => a + n.centavos, 0)],
    notes,
  };
}

export function buildExportTables(model: ReportModel, sections: SectionId[], opts: { receiptLinks?: boolean } = {}): ExportTable[] {
  const want = new Set(sections);
  const gas = model.receipts.filter((r) => r.bucket === "GAS");
  const toll = model.receipts.filter((r) => r.bucket === "TOLL");
  const misc = model.receipts.filter((r) => r.bucket === "MISC");
  const build: Record<SectionId, () => ExportTable> = {
    EXECUTIVE_SUMMARY: () => {
      const s = model.summary;
      const rows: Cell[][] = [
        ["Total spend (approved)", s.totalCentavos], ["Gas", s.gasCentavos], ["Toll", s.tollCentavos],
        ["Miscellaneous", s.miscCentavos], ["Pending (not in totals)", model.pending.totalCentavos],
        ["Rejected (not in totals)", model.rejected.totalCentavos],
      ];
      return {
        id: "EXECUTIVE_SUMMARY", sheet: "Executive Summary",
        columns: [T("Measure", 34), P("Amount")], rows,
        totals: ["Receipts", s.receiptCount],
        notes: [
          ...effectiveFilterLines(model),
          `Budget utilization: ${model.budget.utilizationPct === null ? "N/A" : `${model.budget.utilizationPct}%`}`,
          ...model.insights.map((i) => `Insight: ${i.text}`),
        ],
      };
    },
    EMPLOYEE: () => nodeTable("EMPLOYEE", "Employee", model.groups.EMPLOYEE),
    GAS: () => nodeTable("GAS", "Employee (gas)", groupRows(gas, "EMPLOYEE")),
    TOLL: () => nodeTable("TOLL", "Employee (toll)", groupRows(toll, "EMPLOYEE")),
    MISC_MATRIX: () => {
      const label = new Map(misc.map((r) => [r.category, r.categoryLabel]));
      const cats = [...label.keys()].sort((a, b) => label.get(a)!.localeCompare(label.get(b)!));
      const emp = groupRows(misc, "EMPLOYEE");
      const rows = emp.map((e) => [e.label, ...cats.map((c) => sum(misc.filter((r) => r.ownerId === e.key && r.category === c))), e.centavos]);
      return {
        id: "MISC_MATRIX", sheet: "Miscellaneous Matrix",
        columns: [T("Employee", 30), ...cats.map((c) => P(label.get(c)!, 14)), P("Total")], rows,
        totals: ["Total", ...cats.map((c) => sum(misc.filter((r) => r.category === c))), sum(misc)], notes: [],
      };
    },
    TRENDS: () => nodeTable("TRENDS", "Month", model.groups.MONTH, [`Months follow the ${model.filters.basis.toLowerCase()} date basis.`]),
    COMPARISON: () => {
      const cur = model.summary, prev = model.previous;
      const row = (label: string, k: "totalCentavos" | "gasCentavos" | "tollCentavos" | "miscCentavos"): Cell[] => {
        const c = model.compare[k];
        return [label, cur[k], prev ? prev[k] : null, c ? c.change : null, c ? c.pct : null];
      };
      return {
        id: "COMPARISON", sheet: "Period Comparison",
        columns: [T("Measure", 24), P("Current"), P("Baseline"), P("Change"), PCT("Change %")],
        rows: [row("Total", "totalCentavos"), row("Gas", "gasCentavos"), row("Toll", "tollCentavos"), row("Miscellaneous", "miscCentavos")],
        notes: [model.comparison.range ? `Baseline: ${model.comparison.range.from} to ${model.comparison.range.to}. N/A means a zero or missing baseline.` : "No comparison selected."],
      };
    },
    BUDGET: () => ({
      id: "BUDGET", sheet: "Budget vs Actual",
      columns: [T("Request", 28), T("Kind", 8), P("Requested"), P("Actual"), P("Overrun")],
      rows: model.budget.lines.map((l) => [l.key, l.kind, l.requestedCentavos, l.actualCentavos, l.overrunCentavos]),
      totals: ["Total", "", model.budget.requestedCentavos, model.budget.actualCentavos, model.budget.overrunCentavos],
      notes: [
        BUDGET_NOTE,
        `Utilization: ${model.budget.utilizationPct === null ? "N/A" : `${model.budget.utilizationPct}%`}; excluded ${model.budget.excluded.missingFti} missing FTI and ${model.budget.excluded.zeroRequested} zero requested.`,
        ...(model.budget.flags.ambiguous.length ? [`Ambiguous (reconcile): ${model.budget.flags.ambiguous.join(", ")}`] : []),
        ...(model.budget.flags.incomplete.length ? [`Incomplete (reconcile): ${model.budget.flags.incomplete.join(", ")}`] : []),
      ],
    }),
    RETURNS: () => ({
      id: "RETURNS", sheet: "Cash Returns",
      columns: [T("Liquidation", 24), T("Employee", 28), P("Due"), T("State", 16)],
      rows: model.returns.lines.map((l) => [l.liquidationId, model.groups.EMPLOYEE.find((e) => e.key === l.ownerId)?.label ?? l.ownerId, l.dueCentavos, STATE[l.state]]),
      totals: ["Total due", "", model.returns.dueCentavos, ""],
      notes: [BUDGET_NOTE, "Returns are never subtracted from receipt spend."],
    }),
    AUDIT: () => ({
      id: "AUDIT", sheet: "Audit Exceptions",
      columns: [T("Flag", 22), T("Detail", 60), T("Receipts", 40)],
      rows: model.audit.map((a) => [a.kind === "MISSING_IMAGE" ? "Missing image" : "Possible duplicate", a.detail, a.receiptItemIds.join(", ")]),
      notes: ["Flags prompt review only."],
    }),
    FTI: () => nodeTable("FTI", "FTI / Other", model.groups.FTI, ["Counts are distinct FTIs until trip semantics are verified."]),
    TRANSACTIONS: () => ({
      id: "TRANSACTIONS", sheet: "Detailed Transactions",
      columns: [T("Date", 12), T("Employee", 24), T("FTI / Other", 24), T("Category", 14), T("Description", 40), P("Amount"), T("References", 24), ...(opts.receiptLinks ? [T("Receipt link", 40)] : [])],
      rows: model.receipts.map((r) => [r.date, r.ownerName, r.controlNo || `Other · ${r.liquidationId}`, r.categoryLabel, r.description, r.centavos, r.references.join(", "), ...(opts.receiptLinks ? [r.imageUrl] : [])]),
      totals: ["Total", "", "", "", "", sum(model.receipts), "", ...(opts.receiptLinks ? [""] : [])],
      notes: [],
    }),
  };
  return SECTIONS.filter((s) => want.has(s.id)).map((s) => build[s.id]());
}
