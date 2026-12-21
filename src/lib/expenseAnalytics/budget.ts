import { toCentavos } from "@/lib/expenseAnalytics/money";
import { toManilaDate } from "@/lib/expenseAnalytics/periods";
import { getLiquidationReturnAmount, getLiquidationReturnStatus } from "@/lib/liquidation-returns";
import type { Liquidation } from "@/types/liquidation";
import type { ReportFilters, ReportInput, Scope } from "@/lib/expenseAnalytics/types";

export interface BudgetLine {
  key: string;
  kind: "FTI" | "OTHER";
  requestedCentavos: number | null;
  actualCentavos: number;
  overrunCentavos: number;
}

export interface BudgetPanel {
  /** Comparable requested funds only (resolved, nonzero, unambiguous). */
  requestedCentavos: number;
  /** All actuals, including lines with no comparable budget. */
  actualCentavos: number;
  comparableActualCentavos: number;
  overrunCentavos: number;
  utilizationPct: number | null;
  lines: BudgetLine[];
  excluded: { missingFti: number; zeroRequested: number };
  flags: { ambiguous: string[]; incomplete: string[] };
}

export type ReturnState = "UNRECORDED" | "RETURNED" | "UNAVAILABLE" | "NOT_APPLICABLE";
export interface ReturnsPanel {
  dueCentavos: number;
  lines: { liquidationId: string; ownerId: string; dueCentavos: number; state: ReturnState }[];
}

/**
 * Whole approved liquidations whose approval date is in range. Only the
 * department, employee and source filters apply: category and text filters
 * would compare a partial receipt selection with a full advance.
 */
function approvedInRange(input: ReportInput, f: ReportFilters, scope: Scope): Liquidation[] {
  const users = new Map(input.users.map((u) => [u.userId, u]));
  return input.liquidations.filter((l) => {
    if (String(l.status).toUpperCase() !== "APPROVED") return false;
    const owner = users.get(l.userId);
    if (!owner) return false;
    if (scope !== "ALL" && !scope.includes(owner.departmentId)) return false;
    if (f.departmentIds.length && !f.departmentIds.includes(owner.departmentId)) return false;
    if (f.employeeIds?.length && !f.employeeIds.includes(l.userId)) return false;
    const fti = Boolean((l.controlNo || "").trim());
    if (f.source === "FTI" && !fti) return false;
    if (f.source === "OTHER" && fti) return false;
    const d = toManilaDate(l.approvedDate);
    return d !== null && d >= f.range.from && d <= f.range.to;
  });
}

export function budgetVsActual(input: ReportInput, f: ReportFilters, scope: Scope): BudgetPanel {
  const inRange = approvedInRange(input, f, scope);
  const users = new Map(input.users.map((u) => [u.userId, u]));
  const actualOf = new Map<string, number>();
  for (const r of input.receipts) {
    actualOf.set(r.liquidationId, (actualOf.get(r.liquidationId) ?? 0) + (toCentavos(r.amount) ?? 0));
  }
  const requests = new Map(input.ftiRequests.map((r) => [r.controlNo, r]));
  const lines: BudgetLine[] = [];
  const flags = { ambiguous: [] as string[], incomplete: [] as string[] };
  const excluded = { missingFti: 0, zeroRequested: 0 };
  const comparable = new Set<string>();

  // FTI: one comparison per control number against ALL its approved liquidations.
  const controlNos = [...new Set(inRange.map((l) => (l.controlNo || "").trim()).filter(Boolean))];
  for (const controlNo of controlNos) {
    const every = input.liquidations.filter((l) =>
      (l.controlNo || "").trim() === controlNo && String(l.status).toUpperCase() === "APPROVED");
    // Amounts from owners outside the viewer's scope are never summed or shown.
    const all = every.filter((l) => {
      const owner = users.get(l.userId);
      return owner !== undefined && (scope === "ALL" || scope.includes(owner.departmentId));
    });
    const hidden = every.length > all.length;
    const actual = all.reduce((a, l) => a + (actualOf.get(l.liquidationId) ?? 0), 0);
    const request = requests.get(controlNo);
    const requested = request ? toCentavos(request.totalAmount) : null;
    let usable = requested !== null && requested > 0;
    if (!request) { excluded.missingFti++; flags.incomplete.push(controlNo); usable = false; }
    else if (hidden || all.some((l) => l.userId !== request.userId)) { flags.ambiguous.push(controlNo); usable = false; }
    else if (!requested) { excluded.zeroRequested++; }
    if (all.some((l) => !actualOf.has(l.liquidationId)) && !flags.incomplete.includes(controlNo)) flags.incomplete.push(controlNo);
    lines.push({
      key: controlNo, kind: "FTI",
      requestedCentavos: request ? requested : null,
      actualCentavos: actual,
      overrunCentavos: usable ? Math.max(0, actual - (requested as number)) : 0,
    });
    if (usable) comparable.add(controlNo);
  }

  // Other: compared per liquidation against its manually entered request.
  for (const l of inRange.filter((x) => !(x.controlNo || "").trim())) {
    const requested = toCentavos(l.totalAmountRequested);
    const actual = actualOf.get(l.liquidationId) ?? 0;
    if (!actualOf.has(l.liquidationId)) flags.incomplete.push(l.liquidationId);
    const usable = requested !== null && requested > 0;
    if (!usable) excluded.zeroRequested++;
    lines.push({
      key: l.liquidationId, kind: "OTHER", requestedCentavos: requested,
      actualCentavos: actual, overrunCentavos: usable ? Math.max(0, actual - requested) : 0,
    });
    if (usable) comparable.add(l.liquidationId);
  }

  let requestedCentavos = 0, comparableActual = 0, actualCentavos = 0, overrunCentavos = 0;
  for (const line of lines) {
    actualCentavos += line.actualCentavos;
    overrunCentavos += line.overrunCentavos;
    if (comparable.has(line.key)) { requestedCentavos += line.requestedCentavos as number; comparableActual += line.actualCentavos; }
  }
  return {
    requestedCentavos, actualCentavos, comparableActualCentavos: comparableActual, overrunCentavos,
    utilizationPct: requestedCentavos > 0 ? Math.round((comparableActual / requestedCentavos) * 1000) / 10 : null,
    lines, excluded, flags,
  };
}

export function cashReturns(input: ReportInput, f: ReportFilters, scope: Scope): ReturnsPanel {
  const inRange = approvedInRange(input, f, scope);
  const perControl = new Map<string, number>();
  for (const l of input.liquidations) {
    const c = (l.controlNo || "").trim();
    if (c && String(l.status).toUpperCase() === "APPROVED") perControl.set(c, (perControl.get(c) ?? 0) + 1);
  }
  const panel: ReturnsPanel = { dueCentavos: 0, lines: [] };
  for (const l of inRange) {
    const c = (l.controlNo || "").trim();
    let state: ReturnState;
    const status = getLiquidationReturnStatus(l);
    // A repeated advance on one FTI cannot be attributed to a single liquidation.
    if (l.returnAmountUnavailable || (c && (perControl.get(c) ?? 0) > 1)) state = "UNAVAILABLE";
    else if (status === "RETURNED") state = "RETURNED";
    else if (status === "NOT_RECORDED") state = "UNRECORDED";
    else state = "NOT_APPLICABLE";
    const due = state === "UNRECORDED" ? toCentavos(getLiquidationReturnAmount(l)) ?? 0 : 0;
    panel.dueCentavos += due;
    panel.lines.push({ liquidationId: l.liquidationId, ownerId: l.userId, dueCentavos: due, state });
  }
  return panel;
}
