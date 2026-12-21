import { formatPeso } from "@/lib/expenseAnalytics/money";
import { summarize, groupRows } from "@/lib/expenseAnalytics/model";
import type { BudgetPanel, ReturnsPanel } from "@/lib/expenseAnalytics/budget";
import type { ReceiptRow } from "@/lib/expenseAnalytics/types";

/** Absolute change and percentage relative to baseline. Zero baseline has no percentage. */
export function compare(current: number, baseline: number): { change: number; pct: number | null } {
  const change = current - baseline;
  return { change, pct: baseline === 0 ? null : Math.round((change / baseline) * 1000) / 10 };
}

export interface Insight {
  id: "MOVEMENT" | "TOP_SPENDER" | "TOP_CATEGORY" | "FUEL_SHARE" | "OVERRUN" | "UNRECORDED_RETURN";
  text: string;
  supportingReceiptIds: string[];
}

export interface AuditFlag {
  kind: "MISSING_IMAGE" | "DUPLICATE_REFERENCE";
  receiptItemIds: string[];
  detail: string;
}

const ids = (rows: ReceiptRow[]) => rows.map((r) => r.receiptItemId);

export function buildInsights(args: {
  current: ReceiptRow[];
  baseline: ReceiptRow[] | null;
  budget: BudgetPanel;
  returns: ReturnsPanel;
  liquidationReceipts?: (liquidationId: string) => string[];
}): Insight[] {
  const { current, baseline, budget, returns } = args;
  const out: Insight[] = [];
  const total = summarize(current);
  const receiptsOf = args.liquidationReceipts ?? (() => []);
  if (baseline && current.length) {
    const c = compare(total.totalCentavos, summarize(baseline).totalCentavos);
    const dir = c.change >= 0 ? "up" : "down";
    out.push({
      id: "MOVEMENT",
      text: `Spend is ${dir} ${formatPeso(Math.abs(c.change))}${c.pct === null ? " (no baseline)" : ` (${Math.abs(c.pct)}%)`} against the comparison period.`,
      supportingReceiptIds: ids(current),
    });
  }
  const byEmployee = groupRows(current, "EMPLOYEE")[0];
  if (byEmployee) {
    out.push({
      id: "TOP_SPENDER",
      text: `${byEmployee.label} is the largest spender at ${formatPeso(byEmployee.centavos)}.`,
      supportingReceiptIds: ids(current.filter((r) => r.ownerId === byEmployee.key)),
    });
  }
  const byCategory = groupRows(current, "CATEGORY")[0];
  if (byCategory) {
    out.push({
      id: "TOP_CATEGORY",
      text: `${byCategory.label} leads categories at ${formatPeso(byCategory.centavos)}.`,
      supportingReceiptIds: ids(current.filter((r) => r.category === byCategory.key)),
    });
  }
  if (total.totalCentavos > 0 && total.gasCentavos > 0) {
    const pct = Math.round((total.gasCentavos / total.totalCentavos) * 1000) / 10;
    out.push({ id: "FUEL_SHARE", text: `Fuel is ${pct}% of spend.`, supportingReceiptIds: ids(current.filter((r) => r.bucket === "GAS")) });
  }
  const over = budget.lines.filter((l) => l.overrunCentavos > 0);
  if (over.length) {
    const supporting = current.filter((r) => over.some((l) => l.key === r.controlNo || l.key === r.liquidationId));
    const sup = supporting.length ? ids(supporting) : over.flatMap((l) => receiptsOf(l.key));
    if (sup.length) {
      out.push({ id: "OVERRUN", text: `${over.length} request(s) overran by ${formatPeso(budget.overrunCentavos)}.`, supportingReceiptIds: sup });
    }
  }
  const unrecorded = returns.lines.filter((l) => l.state === "UNRECORDED");
  if (unrecorded.length) {
    const sup = unrecorded.flatMap((l) => receiptsOf(l.liquidationId));
    if (sup.length) {
      out.push({ id: "UNRECORDED_RETURN", text: `${unrecorded.length} return(s) worth ${formatPeso(returns.dueCentavos)} not yet recorded.`, supportingReceiptIds: sup });
    }
  }
  return out;
}

/** Prompts review only; a flag is never a finding of wrongdoing. */
export function auditFlags(rows: ReceiptRow[]): AuditFlag[] {
  const flags: AuditFlag[] = [];
  const missing = rows.filter((r) => !r.imageUrl);
  for (const r of missing) flags.push({ kind: "MISSING_IMAGE", receiptItemIds: [r.receiptItemId], detail: "No receipt image attached." });
  const seen = new Map<string, ReceiptRow[]>();
  for (const r of rows) {
    for (const ref of r.references) {
      const key = `${ref.toLowerCase()}|${r.date}|${r.centavos}`;
      seen.set(key, [...(seen.get(key) ?? []), r]);
    }
  }
  for (const [key, group] of seen) {
    const unique = [...new Map(group.map((r) => [r.receiptItemId, r])).values()];
    if (unique.length > 1) {
      flags.push({ kind: "DUPLICATE_REFERENCE", receiptItemIds: ids(unique), detail: `Reference ${key.split("|")[0]} repeats with the same date and amount.` });
    }
  }
  return flags;
}
