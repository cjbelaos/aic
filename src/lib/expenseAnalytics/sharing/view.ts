import type { ShareRecord } from "@/lib/expenseAnalytics/sharing/service";

/** What the management list may show: never the digest, token or snapshot body. */
export function publicView(r: ShareRecord) {
  const now = Date.now();
  const status = r.revokedAt ? "REVOKED" : r.expiresAt && Date.parse(r.expiresAt) <= now ? "EXPIRED" : "ACTIVE";
  return {
    id: r.id, name: r.name, mode: r.mode, status, expiresAt: r.expiresAt, createdAt: r.createdAt, creatorId: r.creatorId,
    viewCount: r.viewCount, firstViewedAt: r.firstViewedAt, lastViewedAt: r.lastViewedAt, departmentIds: r.settings.departmentIds,
    range: r.settings.range,
  };
}
