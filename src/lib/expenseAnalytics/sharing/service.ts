import type { ExpenseScope } from "@/lib/expenseAnalytics/access";
import { comparisonRange, type ComparisonMode, type DateRange } from "@/lib/expenseAnalytics/periods";
import { buildReport, type ReportModel } from "@/lib/expenseAnalytics/report";
import type { ReportInput } from "@/lib/expenseAnalytics/types";
import {
  checkRequestedScope, defaultExpiry, digestToken, generateToken, maskInput, sanitizeModel,
  type ShareMode, type ShareSettings,
} from "@/lib/expenseAnalytics/sharing/core";

export interface ShareRecord {
  id: string;
  name: string;
  mode: ShareMode;
  tokenDigest: string;
  settings: ShareSettings;
  creatorId: string;
  expiresAt: string | null;
  revokedAt: string | null;
  snapshot: ReportModel | null;
  viewCount: number;
  firstViewedAt: string | null;
  lastViewedAt: string | null;
  createdAt: string;
}

export interface ShareRepository {
  insert(record: ShareRecord): Promise<void>;
  byDigest(digest: string): Promise<ShareRecord | null>;
  byId(id: string): Promise<ShareRecord | null>;
  list(creatorId: string | "ALL"): Promise<ShareRecord[]>;
  update(id: string, patch: Partial<ShareRecord>): Promise<void>;
  recordView(id: string, at: string): Promise<void>;
}

export interface ShareDeps {
  repo: ShareRepository;
  now(): Date;
  /** The creator's CURRENT scope (null when they lost access or were deactivated). */
  creatorScope(userId: string): Promise<ExpenseScope | null>;
  loadInput(): Promise<ReportInput>;
  today(): string;
  newId(): string;
}

export type Actor = { userId: string; scope: ExpenseScope };
export class ShareError extends Error {}

const inScope = (scope: ExpenseScope, ids: number[]) => scope === "ALL" || ids.every((d) => scope.departmentIds.includes(d));
const effective = (scope: ExpenseScope, ids: number[]) => (scope === "ALL" ? ids : ids.filter((d) => scope.departmentIds.includes(d)));

async function modelFor(deps: ShareDeps, settings: ShareSettings, departmentIds: number[], range: DateRange): Promise<ReportModel> {
  const input = maskInput(await deps.loadInput(), settings);
  // A comparison window that starts before the permitted range would reveal data outside it.
  const prev = comparisonRange(range, settings.comparison, deps.today());
  const comparison: ComparisonMode = prev && prev.from < settings.range.from ? "NONE" : settings.comparison;
  const model = buildReport({
    input, scope: { departmentIds }, today: deps.today(), comparison,
    isSuperAdmin: false, now: deps.now(),
    filters: { departmentIds, range, basis: settings.basis, source: settings.source },
  });
  return sanitizeModel(model);
}

export async function createShare(
  deps: ShareDeps,
  creator: Actor,
  args: { name: string; mode: ShareMode; settings: ShareSettings; expiresAt?: string | "NONE" },
): Promise<{ record: ShareRecord; token: string }> {
  const { settings } = args;
  if (!args.name.trim()) throw new ShareError("A name is required.");
  if (!settings.departmentIds.length || !inScope(creator.scope, settings.departmentIds)) throw new ShareError("Departments are outside your scope.");
  if (settings.range.from > settings.range.to || settings.defaultRange.from > settings.defaultRange.to) throw new ShareError("Invalid date range.");
  if (!checkRequestedScope(settings, { range: settings.defaultRange })) throw new ShareError("The default period must sit inside the permitted range.");
  let expiresAt: string | null;
  if (args.expiresAt === "NONE") expiresAt = null;
  else if (args.expiresAt) {
    if (Number.isNaN(Date.parse(args.expiresAt)) || Date.parse(args.expiresAt) <= deps.now().getTime()) throw new ShareError("Expiry must be in the future.");
    expiresAt = new Date(args.expiresAt).toISOString();
  } else expiresAt = defaultExpiry(args.mode, deps.now()).toISOString();

  const token = generateToken();
  const snapshot = args.mode === "SNAPSHOT" ? await modelFor(deps, settings, settings.departmentIds, settings.defaultRange) : null;
  const record: ShareRecord = {
    id: deps.newId(), name: args.name.trim(), mode: args.mode, tokenDigest: digestToken(token), settings,
    creatorId: creator.userId, expiresAt, revokedAt: null, snapshot, viewCount: 0, firstViewedAt: null, lastViewedAt: null,
    createdAt: deps.now().toISOString(),
  };
  await deps.repo.insert(record);
  return { record, token };
}

async function owned(deps: ShareDeps, id: string, actor: Actor): Promise<ShareRecord> {
  const record = await deps.repo.byId(id);
  if (!record || (actor.scope !== "ALL" && record.creatorId !== actor.userId)) throw new ShareError("Link not found.");
  return record;
}

export async function regenerateShare(deps: ShareDeps, id: string, actor: Actor): Promise<{ token: string }> {
  const record = await owned(deps, id, actor);
  if (record.revokedAt) throw new ShareError("A revoked link cannot be regenerated.");
  const token = generateToken();
  await deps.repo.update(record.id, { tokenDigest: digestToken(token) }); // the previous URL stops working
  return { token };
}

export async function extendShare(deps: ShareDeps, id: string, actor: Actor, expiresAt: string | null): Promise<void> {
  const record = await owned(deps, id, actor);
  if (record.revokedAt) throw new ShareError("A revoked link cannot be extended.");
  if (expiresAt !== null && (Number.isNaN(Date.parse(expiresAt)) || Date.parse(expiresAt) <= deps.now().getTime())) throw new ShareError("Expiry must be in the future.");
  await deps.repo.update(record.id, { expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString() });
}

export async function revokeShare(deps: ShareDeps, id: string, actor: Actor): Promise<void> {
  const record = await owned(deps, id, actor);
  await deps.repo.update(record.id, { revokedAt: record.revokedAt ?? deps.now().toISOString() });
}

export type Resolved = { ok: true; record: ShareRecord; model: ReportModel } | { ok: false };

/**
 * Every public request goes through here. It fails closed and answers every failure the same way:
 * unknown, revoked, expired, creator without access, or a request outside the configured scope.
 */
export async function resolveShare(
  deps: ShareDeps,
  token: string,
  requested: { departmentIds?: number[]; range?: DateRange } = {},
): Promise<Resolved> {
  const NO: Resolved = { ok: false };
  if (!token || token.length > 200) return NO;
  const record = await deps.repo.byDigest(digestToken(token));
  if (!record || record.revokedAt) return NO;
  if (record.expiresAt && deps.now().getTime() >= Date.parse(record.expiresAt)) return NO;
  const scope = await deps.creatorScope(record.creatorId);
  if (!scope) return NO;
  const departments = effective(scope, record.settings.departmentIds);
  // The creator must still hold every frozen department; losing one fails the whole link, snapshots included.
  if (departments.length < record.settings.departmentIds.length) return NO;

  let model: ReportModel;
  if (record.mode === "SNAPSHOT") {
    if (!record.snapshot) return NO;
    model = record.snapshot; // immutable: later approvals never change it
  } else {
    const executive = record.mode === "EXECUTIVE";
    if (requested.departmentIds?.length && !executive) return NO;
    if (requested.range && !(executive || record.settings.allowPeriodChange)) return NO;
    if (!checkRequestedScope(record.settings, requested)) return NO;
    const chosen = requested.departmentIds?.length ? requested.departmentIds.filter((d) => departments.includes(d)) : departments;
    if (requested.departmentIds?.length && chosen.length !== requested.departmentIds.length) return NO;
    model = await modelFor(deps, record.settings, chosen, requested.range ?? record.settings.defaultRange);
  }
  await deps.repo.recordView(record.id, deps.now().toISOString());
  return { ok: true, record, model };
}
