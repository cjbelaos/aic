import type { ComparisonMode } from "@/lib/expenseAnalytics/periods";
import type { DateBasis, SourceFilter } from "@/lib/expenseAnalytics/types";

export interface ExpenseQuery {
  from: string;
  to: string;
  basis: DateBasis;
  source: SourceFilter;
  departments: string[];
  employees: string[];
  categories: string[];
  search: string;
  comparison: ComparisonMode;
  compareFrom: string;
  compareTo: string;
}

export type Measure = "TOTAL" | "GAS" | "TOLL" | "MISC" | "BUDGET";

export function defaultQuery(today = new Date()): ExpenseQuery {
  const y = today.getFullYear(), m = today.getMonth() + 1;
  const pad = (n: number) => String(n).padStart(2, "0");
  const last = new Date(y, m, 0).getDate();
  return {
    from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(last)}`, basis: "RECEIPT", source: "ALL",
    departments: [], employees: [], categories: [], search: "", comparison: "PREVIOUS_PERIOD", compareFrom: "", compareTo: "",
  };
}

export function toSearchParams(q: ExpenseQuery): string {
  const p = new URLSearchParams({ from: q.from, to: q.to, basis: q.basis, source: q.source, comparison: q.comparison });
  if (q.departments.length) p.set("departments", q.departments.join(","));
  if (q.employees.length) p.set("employees", q.employees.join(","));
  if (q.categories.length) p.set("categories", q.categories.join(","));
  if (q.search.trim()) p.set("search", q.search.trim());
  if (q.comparison === "CUSTOM") { p.set("compareFrom", q.compareFrom); p.set("compareTo", q.compareTo); }
  return p.toString();
}

export const peso = (centavos: number) =>
  (centavos / 100).toLocaleString("en-PH", { style: "currency", currency: "PHP" });

export const changeText = (c?: { change: number; pct: number | null }) =>
  !c ? "" : `${c.change >= 0 ? "+" : "−"}${peso(Math.abs(c.change))} · ${c.pct === null ? "N/A" : `${c.pct > 0 ? "+" : c.pct < 0 ? "−" : ""}${Math.abs(c.pct)}%`}`;

/** Display format for every date on Expense Analytics. Values sent to the server stay YYYY-MM-DD. */
export const DATE_DISPLAY_FORMAT = "MM/dd/yyyy";

/** Shows a YYYY-MM-DD date as MM/DD/YYYY; anything else is returned unchanged. */
export function displayDate(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : value;
}

/** Shows a timestamp as MM/DD/YYYY, h:mm:ss AM/PM in Manila time. */
export function displayTimestamp(value: string): string {
  return new Date(value).toLocaleString("en-US", {
    timeZone: "Asia/Manila", month: "2-digit", day: "2-digit", year: "numeric",
    hour: "numeric", minute: "2-digit", second: "2-digit",
  });
}
