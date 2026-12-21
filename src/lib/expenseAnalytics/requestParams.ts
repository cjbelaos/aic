import { resolvePreset, type ComparisonMode, type DateRange } from "@/lib/expenseAnalytics/periods";
import type { DateBasis, ReportFilters, SourceFilter } from "@/lib/expenseAnalytics/types";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BASES: DateBasis[] = ["RECEIPT", "APPROVAL", "CREATION"];
const SOURCES: SourceFilter[] = ["ALL", "FTI", "OTHER"];
const COMPARISONS: ComparisonMode[] = ["PREVIOUS_PERIOD", "PREVIOUS_YEAR", "CUSTOM", "NONE"];
const list = (v: string | null) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);

export type ParsedParams =
  | { ok: true; filters: ReportFilters; comparison: ComparisonMode; customRange?: DateRange }
  | { ok: false; error: string };

/** Shared by the report and export routes so both build the same model from the same query. */
export function parseReportParams(q: URLSearchParams, today: string): ParsedParams {
  const month = resolvePreset("THIS_MONTH", today);
  const from = q.get("from") ?? month.from, to = q.get("to") ?? month.to;
  const basis = (q.get("basis") ?? "RECEIPT") as DateBasis;
  const source = (q.get("source") ?? "ALL") as SourceFilter;
  const comparison = (q.get("comparison") ?? "PREVIOUS_PERIOD") as ComparisonMode;
  if (!DATE.test(from) || !DATE.test(to) || from > to) return { ok: false, error: "Valid from and to dates are required." };
  if (!BASES.includes(basis) || !SOURCES.includes(source) || !COMPARISONS.includes(comparison)) return { ok: false, error: "Invalid basis, source or comparison." };
  const departmentIds = list(q.get("departments")).map(Number);
  if (departmentIds.some((d) => !Number.isInteger(d))) return { ok: false, error: "Invalid departments." };
  const cf = q.get("compareFrom"), ct = q.get("compareTo");
  if (comparison === "CUSTOM" && !(cf && ct && DATE.test(cf) && DATE.test(ct) && cf <= ct)) return { ok: false, error: "Custom comparison needs valid dates." };
  return {
    ok: true, comparison,
    customRange: cf && ct ? { from: cf, to: ct } : undefined,
    filters: { departmentIds, range: { from, to }, basis, source, employeeIds: list(q.get("employees")), categories: list(q.get("categories")), search: q.get("search") ?? "" },
  };
}
