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

/** Removes what must not leave the server: data-quality details and raw receipt URLs. */
export function sanitizeModel(model: ReportModel, settings: ShareSettings): ReportModel {
  return {
    ...model,
    quality: undefined,
    receipts: model.receipts.map((r) => (settings.receiptLinks || !r.imageUrl ? r : { ...r, imageUrl: "[hidden]" })),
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
