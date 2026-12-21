import { toCentavos } from "@/lib/expenseAnalytics/money";
import { classifyReceipt } from "@/lib/expenseAnalytics/classify";
import { toManilaDate } from "@/lib/expenseAnalytics/periods";
import type {
  DataQuality, DateBasis, GroupBy, GroupNode, ReceiptRow, ReportFilters, ReportInput, RowStatus, Scope,
} from "@/lib/expenseAnalytics/types";

function rowStatus(status: string): RowStatus | null {
  const s = status.trim().toUpperCase();
  if (s === "APPROVED") return "APPROVED";
  if (s === "SUBMITTED" || s === "REQUESTED_FOR_CHANGE") return "PENDING";
  if (s === "REJECTED") return "REJECTED";
  return null; // SAVED drafts and unknown states are not spend
}

/** Joins receipts to their liquidation and owner, in centavos, inside the viewer's scope. */
export function buildRows(
  input: ReportInput,
  scope: Scope,
): { rows: ReceiptRow[]; quality: DataQuality } {
  const liquidations = new Map(input.liquidations.map((l) => [l.liquidationId, l]));
  const users = new Map(input.users.map((u) => [u.userId, u]));
  const misc = new Map(input.misc.map((m) => [m.code, m.description]));
  const unresolved = new Set<string>();
  const quality: DataQuality = { unresolvedOwners: 0, badAmounts: 0 };
  const rows: ReceiptRow[] = [];
  for (const item of input.receipts) {
    const liq = liquidations.get(item.liquidationId);
    const status = liq ? rowStatus(String(liq.status)) : null;
    if (!liq || !status) continue;
    const owner = users.get(liq.userId);
    if (!owner) { unresolved.add(liq.userId); continue; }
    if (scope !== "ALL" && !scope.includes(owner.departmentId)) continue;
    const centavos = toCentavos(item.amount);
    if (centavos === null) { quality.badAmounts++; continue; }
    const date = toManilaDate(item.date);
    const controlNo = (liq.controlNo || "").trim();
    const kind = classifyReceipt(item.category, misc);
    rows.push({
      receiptItemId: item.receiptItemId,
      liquidationId: liq.liquidationId,
      ownerId: owner.userId,
      ownerName: owner.fullName,
      departmentId: owner.departmentId,
      date: date ?? "",
      approvalDate: toManilaDate(liq.approvedDate),
      creationDate: toManilaDate(liq.createdAt),
      status,
      source: controlNo ? "FTI" : "OTHER",
      controlNo,
      description: item.description || "",
      category: item.category,
      categoryLabel: misc.get(item.category) || item.category,
      bucket: kind.bucket,
      unclassified: kind.unclassified,
      centavos,
      imageUrl: (item.receiptImageUrl || "").trim(),
      references: [item.siNumber, item.drNumber, item.crNumber, item.bsNumber, item.orNumber, item.refNo]
        .map((r) => (r || "").trim()).filter(Boolean),
    });
  }
  quality.unresolvedOwners = unresolved.size;
  return { rows, quality };
}

const basisDate = (r: ReceiptRow, basis: ReportFilters["basis"]) =>
  basis === "RECEIPT" ? r.date || null : basis === "APPROVAL" ? r.approvalDate : r.creationDate;

/** Applies department, source, employee, category, search and the date basis. */
export function selectRows(rows: ReceiptRow[], f: ReportFilters) {
  const out = { approved: [] as ReceiptRow[], pending: [] as ReceiptRow[], rejected: [] as ReceiptRow[], excludedMissingDate: 0 };
  const needle = (f.search || "").trim().toLowerCase();
  for (const r of rows) {
    if (f.departmentIds.length && !f.departmentIds.includes(r.departmentId)) continue;
    if (f.source !== "ALL" && r.source !== f.source) continue;
    if (f.employeeIds?.length && !f.employeeIds.includes(r.ownerId)) continue;
    if (f.categories?.length && !f.categories.includes(r.category)) continue;
    if (needle && !r.description.toLowerCase().includes(needle)) continue;
    const d = basisDate(r, f.basis);
    if (!d) { out.excludedMissingDate++; continue; }
    if (d < f.range.from || d > f.range.to) continue;
    (r.status === "APPROVED" ? out.approved : r.status === "PENDING" ? out.pending : out.rejected).push(r);
  }
  return out;
}

export function summarize(rows: ReceiptRow[]) {
  const s = { totalCentavos: 0, gasCentavos: 0, tollCentavos: 0, miscCentavos: 0, receiptCount: rows.length, distinctFtiCount: 0 };
  const ftis = new Set<string>();
  for (const r of rows) {
    s.totalCentavos += r.centavos;
    if (r.bucket === "GAS") s.gasCentavos += r.centavos;
    else if (r.bucket === "TOLL") s.tollCentavos += r.centavos;
    else s.miscCentavos += r.centavos;
    if (r.controlNo) ftis.add(r.controlNo);
  }
  s.distinctFtiCount = ftis.size;
  return s;
}

type Level = (r: ReceiptRow) => { key: string; label: string } | null;
const employee: Level = (r) => ({ key: r.ownerId, label: r.ownerName });
const category: Level = (r) => ({ key: r.category, label: r.categoryLabel });
const BUCKET_LABEL = { GAS: "Gas", TOLL: "Toll", MISC: "Miscellaneous" } as const;
const bucket: Level = (r) => ({ key: r.bucket, label: BUCKET_LABEL[r.bucket] });
const miscCategory: Level = (r) => (r.bucket === "MISC" ? category(r) : null);
const monthOf = (basis: DateBasis): Level => (r) => {
  const d = (basis === "APPROVAL" ? r.approvalDate : basis === "CREATION" ? r.creationDate : r.date) || "";
  return { key: d.slice(0, 7) || "(no date)", label: d.slice(0, 7) || "(no date)" };
};
const fti: Level = (r) => r.controlNo
  ? { key: r.controlNo, label: r.controlNo }
  : { key: `OTHER:${r.liquidationId}`, label: `Other · ${r.liquidationId}` };

const levelsFor = (basis: DateBasis): Record<GroupBy, Level[]> => ({
  EMPLOYEE: [employee, bucket, miscCategory],
  CATEGORY: [category, employee],
  MONTH: [monthOf(basis), employee, category],
  FTI: [fti, employee, category],
});

function build(rows: ReceiptRow[], levels: Level[]): GroupNode[] {
  const [level, ...rest] = levels;
  if (!level) return [];
  const groups = new Map<string, { label: string; rows: ReceiptRow[] }>();
  const passthrough: ReceiptRow[] = [];
  for (const r of rows) {
    const g = level(r);
    if (!g) { passthrough.push(r); continue; }
    const entry = groups.get(g.key) ?? { label: g.label, rows: [] };
    entry.rows.push(r);
    groups.set(g.key, entry);
  }
  if (passthrough.length) return build(rows, rest); // level does not apply to these rows
  return [...groups].map(([key, g]) => {
    const children = build(g.rows, rest);
    return {
      key, label: g.label,
      centavos: g.rows.reduce((a, r) => a + r.centavos, 0),
      receiptCount: g.rows.length,
      children,
      receipts: children.length ? undefined : g.rows,
    };
  }).sort((a, b) => b.centavos - a.centavos || a.label.localeCompare(b.label));
}

/** `basis` only affects MONTH grouping: months follow the report's date basis. */
export function groupRows(rows: ReceiptRow[], by: GroupBy, basis: DateBasis = "RECEIPT"): GroupNode[] {
  return build(rows, levelsFor(basis)[by]);
}
