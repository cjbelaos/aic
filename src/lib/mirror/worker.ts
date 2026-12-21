import { dbQuery, inTransaction, tryExclusive, txQuery } from "@/lib/db/postgres";
import { mirrorTab, mirrorTabs } from "@/lib/mirror/registry";
import { renderRows } from "@/lib/mirror/render";
import { planBatch } from "@/lib/mirror/plan";
import { sheetsIO, type SheetIO } from "@/lib/mirror/io";
import { keyIndexOf } from "@/lib/mirror/reconcile";
import { TRACKER_QUEUES } from "@/lib/mirror/registry";
import type { TrackerChanges, TrackerFailure } from "@/lib/mirror/trackers";

/**
 * One cycle of the Sheets mirror (plan 2026-12-18-sheets-mirror Task 5). Per tab: take the changed keys,
 * render them, plan one batch, write it, then record the new row positions and clear the keys it wrote,
 * all in one transaction. A failure keeps every key and delays the next attempt; the app's saves are
 * never involved (no database lock is held while Google is being called).
 */
export interface TabReport { updated: number; appended: number; deleted: number; deferred: number; error?: string; waiting?: boolean; /** Tracker documents refused on purpose because a person changed their row; cleared from the queue. */ leftAlone?: number }
export interface CycleReport { tabs: Record<string, TabReport>; /** Another cycle was already running. */ skipped?: boolean; /** The time budget ran out; the rest waits for the next cycle. */ partial?: boolean }
export interface CycleOptions {
  tabs?: string[]; maxRows?: number; io?: SheetIO;
  /** Ignore the retry delay (Run now). */ force?: boolean;
  /** Stop starting new tabs after this many ms (default 200,000, under the 300 s the job may run). */ budgetMs?: number;
  /** Tracker documents taken per cycle (default 25: each costs several Sheets calls). */ trackerBatch?: number;
  /** Replaces the tracker writers (tests). */ trackers?: (changed: TrackerChanges) => Promise<{ failed?: Pick<TrackerFailure, "key" | "error">[]; leftAlone?: { key: string }[] } | void>;
}

const ACTOR = "system:mirror";

/**
 * Tabs whose changes also change a tracker row, and how to find the document each key belongs to.
 * The queue is kept in aic.mirror_dirty under the names "Tracker:<kind>", so a tracker failure retries like a tab's.
 */
const TRACKER_SOURCES: Record<string, { kind: keyof TrackerChanges; lookup?: { table: string; keyColumn: string; documentColumn: string } }> = {
  ServiceInvoices: { kind: "serviceInvoices" },
  ServiceInvoiceItems: { kind: "serviceInvoices", lookup: { table: "aic.service_invoice_items", keyColumn: "id", documentColumn: "invoice_no" } },
  SalesInvoices: { kind: "salesInvoices" },
  SalesInvoiceItems: { kind: "salesInvoices", lookup: { table: "aic.sales_invoice_items", keyColumn: "id", documentColumn: "invoice_no" } },
  SalesOrders: { kind: "salesOrders" },
  SalesOrderItems: { kind: "salesOrders", lookup: { table: "aic.sales_order_items", keyColumn: "sales_order_item_id", documentColumn: "sales_order_id" } },
  SalesOrderFulfillments: { kind: "salesOrders", lookup: { table: "aic.sales_order_fulfillments", keyColumn: "fulfillment_id", documentColumn: "sales_order_id" } },
  SalesOrderDocuments: { kind: "salesOrders", lookup: { table: "aic.sales_order_documents", keyColumn: "document_id", documentColumn: "sales_order_id" } },
  SalesOrderDocumentLinks: { kind: "salesOrders", lookup: { table: "aic.sales_order_document_links", keyColumn: "link_id", documentColumn: "sales_order_id" } },
  ProformaInvoices: { kind: "proformas" },
};
const TRACKER_TABS: Record<keyof TrackerChanges, string> = { serviceInvoices: TRACKER_QUEUES.serviceInvoices, salesInvoices: TRACKER_QUEUES.salesInvoices, salesOrders: TRACKER_QUEUES.salesOrders, proformas: TRACKER_QUEUES.proformas };
export const DEFAULT_MAX_ROWS = 500;
export const DEFAULT_BUDGET_MS = 200_000;
export const DEFAULT_TRACKER_BATCH = 25;
/** What a tab's state says while a batch is being written. If a cycle dies mid-write this text stays, and the next one checks the Sheet first. */
export const IN_FLIGHT = "A batch is in flight: it was being written to the Sheet and may not have finished.";
const errorText = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 500);
const isRateLimit = (error: unknown) => {
  const { code, status, message } = (error ?? {}) as { code?: unknown; status?: unknown; message?: unknown };
  return Number(code) === 429 || Number(status) === 429 || /quota exceeded|rate ?limit/i.test(String(message ?? ""));
};

export async function runMirrorCycle(options: CycleOptions = {}): Promise<CycleReport> {
  const held = await tryExclusive("aic:mirror", () => cycle(options));
  return held ? held.result : { tabs: {}, skipped: true };
}

async function cycle(options: CycleOptions): Promise<CycleReport> {
  const io = options.io ?? sheetsIO();
  const known = new Set(mirrorTabs().map((t) => t.tab));
  const pending = await dbQuery<{ tab: string }>("select distinct tab from aic.mirror_dirty order by tab");
  const wanted = pending.map((r) => r.tab).filter((tab) => known.has(tab) && (!options.tabs || options.tabs.includes(tab)));
  const report: CycleReport = { tabs: {} };
  let rateLimited = false;
  const started = Date.now();
  const budget = options.budgetMs ?? DEFAULT_BUDGET_MS;
  for (const tab of wanted) {
    if (Date.now() - started > budget) { report.partial = true; break; }
    try {
      report.tabs[tab] = await syncTab(tab, io, options);
    } catch (error) {
      report.tabs[tab] = { updated: 0, appended: 0, deleted: 0, deferred: await pendingCount(tab), error: errorText(error) };
      await recordFailure(tab, error);
      if (isRateLimit(error)) { rateLimited = true; break; } // Google is busy: leave the other tabs for the next cycle
    }
  }
  if (!rateLimited && !report.partial && Date.now() - started <= budget) await syncTrackers(options, report);
  else if (!rateLimited) report.partial = true;
  return report;
}

/**
 * Runs the tracker writers for the documents the table step just wrote (and any left from an earlier failure).
 * A small batch per cycle, each document cleared on its own: one that cannot be written goes to the back of the queue
 * instead of blocking the rest (final review C2).
 */
async function syncTrackers(options: CycleOptions, report: CycleReport) {
  const take = options.trackerBatch ?? DEFAULT_TRACKER_BATCH;
  for (const kind of Object.keys(TRACKER_TABS) as (keyof TrackerChanges)[]) {
    const tab = TRACKER_TABS[kind];
    if (options.tabs && !options.tabs.includes(tab)) continue;
    const taken = await dbQuery<{ key: string; changed_at: string }>(
      "select key, changed_at::text as changed_at from aic.mirror_dirty where tab = $1 order by changed_at, key limit $2", [tab, take]);
    if (!taken.length) continue;
    const [state] = await dbQuery<{ wait: boolean; last_error: string | null }>("select next_attempt_at > now() as wait, last_error from aic.mirror_state where tab = $1", [tab]);
    if (state?.wait && !options.force) { report.tabs[tab] = { updated: 0, appended: 0, deleted: 0, deferred: await pendingCount(tab), error: state.last_error ?? undefined, waiting: true }; continue; }
    let failed: { key: string; error: string }[];
    let leftAlone = 0;
    try {
      const run = options.trackers ?? (await import("@/lib/mirror/trackers")).mirrorTrackers;
      const result = await run({ serviceInvoices: [], salesInvoices: [], salesOrders: [], proformas: [], [kind]: taken.map((r) => r.key) });
      failed = (result && result.failed ? result.failed : []).map((f) => ({ key: f.key, error: f.error }));
      leftAlone = result && result.leftAlone ? result.leftAlone.length : 0;
    } catch (error) {
      failed = taken.map((r) => ({ key: r.key, error: errorText(error) }));
    }
    const bad = new Set(failed.map((f) => f.key));
    const done = taken.filter((r) => !bad.has(r.key)); // includes the documents left alone: they are finished, not failed
    const message = failed.length ? errorText(new Error(`${failed.length} document(s) not written, for example ${failed[0].key}: ${failed[0].error}`)) : null;
    await inTransaction(ACTOR, async () => {
      if (done.length) {
        await txQuery(
          "delete from aic.mirror_dirty d using unnest($2::text[], $3::timestamptz[]) as t(k, c) where d.tab = $1 and d.key = t.k and d.changed_at = t.c",
          [tab, done.map((r) => r.key), done.map((r) => r.changed_at)]);
      }
      if (failed.length) {
        // to the back of the queue, so the documents behind it get their turn
        await txQuery("update aic.mirror_dirty set changed_at = clock_timestamp() where tab = $1 and key = any($2::text[])", [tab, failed.map((f) => f.key)]);
      }
      if (done.length) {
        await txQuery(
          `insert into aic.mirror_state (tab, last_sync_at, last_error, attempts, next_attempt_at) values ($1, now(), $2, 0, null)
           on conflict (tab) do update set last_sync_at = now(), last_error = $2, attempts = 0, next_attempt_at = null`, [tab, message]);
      }
    });
    if (failed.length && !done.length) await recordFailure(tab, new Error(message ?? "failed"));
    report.tabs[tab] = { updated: done.length - leftAlone, appended: 0, deleted: 0, deferred: await pendingCount(tab), ...(leftAlone ? { leftAlone } : {}), ...(message ? { error: message } : {}) };
    if (failed.some((f) => isRateLimit({ message: f.error }))) return; // Google is busy: stop here
  }
}

async function verifyRows(tab: string, spreadsheetId: string, io: SheetIO, plan: { updates: { row: number }[]; deletes: number[] }, rowOf: Map<string, number>) {
  const keyIndex = keyIndexOf(tab);
  if (keyIndex < 0) throw new Error(`The last write to "${tab}" did not finish and this tab has no key column to check its rows by; the Sheet differs from the row map until you reconcile it.`);
  const keyAt = new Map([...rowOf].map(([key, row]) => [row, key]));
  const sheet = await io.readTab(spreadsheetId, tab);
  for (const row of [...plan.updates.map((u) => u.row), ...plan.deletes]) {
    const expected = keyAt.get(row);
    const found = String(sheet[row - 1]?.[keyIndex] ?? "");
    if (expected === undefined || found !== expected) {
      throw new Error(`Row ${row} of "${tab}" does not hold ${expected ?? "the expected record"} (it holds "${found}"): the Sheet differs from the row map after an interrupted write. Reconcile this tab.`);
    }
  }
}

async function markInFlight(tab: string) {
  await inTransaction(ACTOR, () => txQuery(
    `insert into aic.mirror_state (tab, last_error) values ($1, $2)
     on conflict (tab) do update set last_error = $2`, [tab, IN_FLIGHT]));
}

const pendingCount = async (tab: string) =>
  Number((await dbQuery<{ n: string }>("select count(*) as n from aic.mirror_dirty where tab = $1", [tab]))[0]?.n ?? 0);

async function recordFailure(tab: string, error: unknown) {
  await inTransaction(ACTOR, () => txQuery(
    `insert into aic.mirror_state (tab, last_error, attempts, next_attempt_at)
       values ($1, $2, 1, now() + interval '2 minutes')
     on conflict (tab) do update set last_error = $2, attempts = aic.mirror_state.attempts + 1,
       next_attempt_at = now() + least(power(2, aic.mirror_state.attempts + 1), 60) * interval '1 minute'`,
    [tab, errorText(error)],
  ));
}

async function syncTab(tab: string, io: SheetIO, options: CycleOptions): Promise<TabReport> {
  const maxRows = options.maxRows ?? DEFAULT_MAX_ROWS;
  const { spreadsheetEnv, protectedColumns } = mirrorTab(tab);

  const [state] = await dbQuery<{ wait: boolean; last_error: string | null }>(
    "select next_attempt_at > now() as wait, last_error from aic.mirror_state where tab = $1", [tab]);
  if (state?.wait && !options.force) {
    return { updated: 0, appended: 0, deleted: 0, deferred: await pendingCount(tab), error: state.last_error ?? undefined, waiting: true };
  }

  const spreadsheetId = process.env[spreadsheetEnv];
  if (!spreadsheetId) throw new Error(`${spreadsheetEnv} is not set.`);

  // The oldest changes first. changed_at is kept so a key saved again while we write stays dirty.
  const taken = await dbQuery<{ key: string; changed_at: string }>(
    "select key, changed_at::text as changed_at from aic.mirror_dirty where tab = $1 order by changed_at, key limit $2", [tab, maxRows]);
  const keys = taken.map((r) => r.key);
  const rendered = await renderRows(tab, keys);
  const rowOf = new Map((await dbQuery<{ key: string; row_number: number }>(
    "select key, row_number from aic.mirror_rows where tab = $1 and key = any($2::text[])", [tab, keys])).map((r) => [r.key, r.row_number]));

  const [{ last }] = await dbQuery<{ last: number | null }>("select max(row_number) as last from aic.mirror_rows where tab = $1", [tab]);
  let lastRow = last ?? 0;
  if (lastRow === 0) {
    // Nothing is recorded for this tab yet. If the Sheet already holds records the row map was never seeded:
    // writing now would overwrite them.
    const existing = await io.readTab(spreadsheetId, tab);
    if (existing.length > 1) throw new Error(`The tab "${tab}" already has rows and its row positions are not seeded yet; seed or reconcile it first.`);
    lastRow = 1; // the header row
  }

  const { plan, rowAfter, deferredKeys } = planBatch({ rendered, dirtyKeys: keys, rowOf, lastRow, protectedColumns, maxRows });
  if (plan.updates.length || plan.appends.length || plan.deletes.length) {
    // After a failed or interrupted attempt Google may already hold part of the batch, so the row map cannot be trusted
    // blindly: every row we are about to change must still hold the record we think it does (final review C1).
    if (state?.last_error && (plan.updates.length || plan.deletes.length)) await verifyRows(tab, spreadsheetId, io, plan, rowOf);
    await markInFlight(tab);
    await io.applyBatch(spreadsheetId, tab, plan);
  }

  const handled = taken.filter((r) => !deferredKeys.includes(r.key));
  await inTransaction(ACTOR, async () => {
    const deletedKeys = [...rowOf.keys()].filter((key) => !rowAfter.has(key));
    if (deletedKeys.length) await txQuery("delete from aic.mirror_rows where tab = $1 and key = any($2::text[])", [tab, deletedKeys]);
    if (plan.deletes.length) {
      await txQuery(
        "update aic.mirror_rows set row_number = row_number - (select count(*) from unnest($2::int[]) d where d < row_number) where tab = $1 and row_number > $3",
        [tab, plan.deletes, Math.min(...plan.deletes)]);
    }
    const appendedKeys = [...rowAfter.keys()].filter((key) => !rowOf.has(key));
    if (appendedKeys.length) {
      await txQuery(
        "insert into aic.mirror_rows (tab, key, row_number) select $1, k, r from unnest($2::text[], $3::int[]) as t(k, r) on conflict (tab, key) do update set row_number = excluded.row_number",
        [tab, appendedKeys, appendedKeys.map((key) => rowAfter.get(key))]);
    }
    if (handled.length) {
      await txQuery(
        "delete from aic.mirror_dirty d using unnest($2::text[], $3::timestamptz[]) as t(k, c) where d.tab = $1 and d.key = t.k and d.changed_at = t.c",
        [tab, handled.map((r) => r.key), handled.map((r) => r.changed_at)]);
    }
    const source = TRACKER_SOURCES[tab];
    if (source && handled.length) {
      const keys = source.lookup
        ? (await txQuery<{ d: string }>(`select distinct ${source.lookup.documentColumn}::text as d from ${source.lookup.table} where ${source.lookup.keyColumn}::text = any($1::text[])`, [handled.map((r) => r.key)])).map((r) => r.d)
        : handled.map((r) => r.key);
      if (keys.length) {
        await txQuery(
          "insert into aic.mirror_dirty (tab, key) select $1, k from unnest($2::text[]) as k on conflict (tab, key) do update set changed_at = clock_timestamp()",
          [TRACKER_TABS[source.kind], keys]);
      }
    }
    await txQuery(
      `insert into aic.mirror_state (tab, last_sync_at, last_error, attempts, next_attempt_at) values ($1, now(), null, 0, null)
       on conflict (tab) do update set last_sync_at = now(), last_error = null, attempts = 0, next_attempt_at = null`, [tab]);
  });

  return { updated: plan.updates.length, appended: plan.appends.length, deleted: plan.deletes.length, deferred: await pendingCount(tab) };
}
