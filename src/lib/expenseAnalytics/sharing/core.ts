import { createHash, randomBytes } from "node:crypto";
import type { ComparisonMode, DateRange } from "@/lib/expenseAnalytics/periods";
import type { ReportModel } from "@/lib/expenseAnalytics/report";
import type { DateBasis, GroupBy, ReportInput, SourceFilter } from "@/lib/expenseAnalytics/types";

export type ShareMode = "SNAPSHOT" | "LIVE" | "EXECUTIVE";

export interface ShareSettings {
  /** Frozen at creation: a department added later is never included. */
  departmentIds: number[];
  /** Permitted date range; requests outside it are refused. */
  range: DateRange;
  defaultRange: DateRange;
  basis: DateBasis;
  source: SourceFilter;
  comparison: ComparisonMode;
  allowPeriodChange: boolean;
  grouping: GroupBy;
  employeeDetail: boolean;
  descriptions: boolean;
  receipts: boolean;
  receiptLinks: boolean;
  excel: boolean;
  pdf: boolean;
  print: boolean;
}

/** 32 random bytes, base64url (43 characters). Shown once; only its digest is stored. */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function digestToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const DAY = 86_400_000;
/** 7 days for individual reports, 30 days (renewable) for executive links. `null` is never used as a default. */
export function defaultExpiry(mode: ShareMode, now: Date): Date {
  return new Date(now.getTime() + (mode === "EXECUTIVE" ? 30 : 7) * DAY);
}

/** Masks employees and blanks descriptions in the input, so the built model never holds them. */
export function maskInput(input: ReportInput, settings: ShareSettings): ReportInput {
  const alias = new Map<string, string>();
  if (!settings.employeeDetail) input.users.forEach((u, i) => alias.set(u.userId, `E${i + 1}`));
  const id = (userId: string) => alias.get(userId) ?? userId;
  return {
    ...input,
    users: input.users.map((u, i) => (settings.employeeDetail ? u : { ...u, userId: id(u.userId), fullName: `Employee ${i + 1}` })),
    liquidations: input.liquidations.map((l) => ({
      ...l,
      userId: id(l.userId),
      ...(settings.employeeDetail ? {} : { approvedByUserId: undefined, approvedByName: undefined, approvedBySignatureUrl: undefined, approvalComment: undefined }),
    })),
    ftiRequests: input.ftiRequests.map((r) => ({ ...r, userId: id(r.userId) })),
    receipts: input.receipts.map((r) => (settings.descriptions ? r : { ...r, description: "" })),
  };
}

/**
 * Removes what must not leave the server: data-quality details and raw receipt URLs. Drive URLs are never
 * returned, whatever the settings; allowed receipts are fetched through the token-checked receipt route.
 */
export function sanitizeModel(model: ReportModel): ReportModel {
  return {
    ...model,
    quality: undefined,
    receipts: model.receipts.map((r) => (r.imageUrl ? { ...r, imageUrl: "[hidden]" } : r)),
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BOOLEANS = ["allowPeriodChange", "employeeDetail", "descriptions", "receipts", "receiptLinks", "excel", "pdf", "print"] as const;
const COMPARISONS: ComparisonMode[] = ["PREVIOUS_PERIOD", "PREVIOUS_YEAR", "NONE"];
const range = (v: unknown): DateRange | null => {
  const r = v as DateRange | null;
  return r && typeof r.from === "string" && typeof r.to === "string" && DATE.test(r.from) && DATE.test(r.to) && r.from <= r.to ? { from: r.from, to: r.to } : null;
};

/** Whitelists and type-checks client settings; unknown keys are dropped. `null` means invalid. */
export function parseShareSettings(raw: unknown): ShareSettings | null {
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== "object") return null;
  const ids = o.departmentIds;
  if (!Array.isArray(ids) || !ids.length || !ids.every((d) => Number.isInteger(d))) return null;
  const permitted = range(o.range), def = range(o.defaultRange);
  if (!permitted || !def) return null;
  if (!["RECEIPT", "APPROVAL", "CREATION"].includes(o.basis as string)) return null;
  if (!["ALL", "FTI", "OTHER"].includes(o.source as string)) return null;
  if (!COMPARISONS.includes(o.comparison as ComparisonMode)) return null;
  if (!["EMPLOYEE", "CATEGORY", "MONTH", "FTI"].includes(o.grouping as string)) return null;
  const flags = {} as Record<(typeof BOOLEANS)[number], boolean>;
  for (const k of BOOLEANS) {
    if (typeof o[k] !== "boolean") return null;
    flags[k] = o[k] as boolean;
  }
  return {
    departmentIds: [...new Set(ids as number[])], range: permitted, defaultRange: def,
    basis: o.basis as DateBasis, source: o.source as SourceFilter, comparison: o.comparison as ComparisonMode,
    grouping: o.grouping as GroupBy, ...flags,
  };
}

/** True only when the requested departments and dates sit inside what the link permits. */
export function checkRequestedScope(
  settings: ShareSettings,
  requested: { departmentIds?: number[]; range?: DateRange },
): boolean {
  if (requested.departmentIds?.some((d) => !settings.departmentIds.includes(d))) return false;
  const r = requested.range;
  if (r && (r.from < settings.range.from || r.to > settings.range.to || r.from > r.to)) return false;
  return true;
}
