import { dbQuery } from "@/lib/db/postgres";
import { mirrorTabs } from "@/lib/mirror/registry";
import type { ReconcileResult } from "@/lib/mirror/reconcile";

/** What the admin page shows for each mirrored tab and each tracker queue. */
export interface MirrorTabStatus {
  tab: string;
  workbook: string;
  pending: number;
  lastSyncAt: string | null;
  lastError: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastReconcileAt: string | null;
  lastReconcile: ReconcileResult | null;
}

const TRACKER_QUEUES = ["Tracker:ServiceInvoices", "Tracker:SalesInvoices", "Tracker:SalesOrders", "Tracker:ProformaInvoices"];

export async function readMirrorStatus(): Promise<{ tabs: MirrorTabStatus[] }> {
  const [pending, state] = await Promise.all([
    dbQuery<{ tab: string; n: string }>("select tab, count(*) as n from aic.mirror_dirty group by tab"),
    dbQuery<{ tab: string; last_sync_at: string | null; last_error: string | null; attempts: number; next_attempt_at: string | null; last_reconcile_at: string | null; last_reconcile: ReconcileResult | null }>(
      "select tab, last_sync_at::text, last_error, attempts, next_attempt_at::text, last_reconcile_at::text, last_reconcile from aic.mirror_state"),
  ]);
  const pendingBy = new Map(pending.map((row) => [row.tab, Number(row.n)]));
  const stateBy = new Map(state.map((row) => [row.tab, row]));
  const rows = [
    ...mirrorTabs().map((t) => ({ tab: t.tab, workbook: t.workbook })),
    ...TRACKER_QUEUES.map((tab) => ({ tab, workbook: "trackers" })),
  ];
  return {
    tabs: rows.map(({ tab, workbook }) => {
      const s = stateBy.get(tab);
      return {
        tab, workbook,
        pending: pendingBy.get(tab) ?? 0,
        lastSyncAt: s?.last_sync_at ?? null,
        lastError: s?.last_error ?? null,
        attempts: s?.attempts ?? 0,
        nextAttemptAt: s?.next_attempt_at ?? null,
        lastReconcileAt: s?.last_reconcile_at ?? null,
        lastReconcile: s?.last_reconcile ?? null,
      };
    }),
  };
}
