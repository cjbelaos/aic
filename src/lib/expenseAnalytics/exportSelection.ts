import { SECTIONS, type SectionId } from "@/lib/expenseAnalytics/exportTables";

const ALL = SECTIONS.map((s) => s.id);
const CURRENT: Record<string, SectionId[]> = {
  summary: ["EXECUTIVE_SUMMARY", "TRENDS", "COMPARISON"],
  employee: ["EMPLOYEE", "FTI", "TRANSACTIONS"],
  fuel: ["GAS"],
  misc: ["MISC_MATRIX"],
  budget: ["BUDGET", "RETURNS"],
  audit: ["AUDIT"],
};

/** Complete means all permitted sections within the active filters. `null` = invalid request. */
export function resolveSelection(mode: string, view: string, sections: string[]): SectionId[] | null {
  if (mode === "complete") return ALL;
  if (mode === "current") return CURRENT[view] ?? CURRENT.summary;
  if (mode === "custom") {
    if (!sections.length || sections.some((s) => !ALL.includes(s as SectionId))) return null;
    return ALL.filter((id) => sections.includes(id));
  }
  return null;
}
