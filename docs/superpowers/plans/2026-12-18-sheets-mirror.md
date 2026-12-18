# Supabase to Google Sheets Mirror Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep every mirrored Google Sheets tab and tracker a complete, read-only copy of Supabase, at most about 10 minutes behind, self-repairing and rollback-faithful.

**Architecture:** Database triggers note every changed key in `aic.mirror_dirty` in the save's own transaction. A worker (cron every 10 minutes, plus on demand) renders the changed rows with the existing `SHEET_COLUMNS` SQL, plans one batch per tab (updates, appends, bottom-up row deletes) and writes it through a mirror-only write window in `googleSheets.ts`. Trackers reuse the existing tracker sync code inside that window. A nightly reconcile reads each tab once and corrects any difference from Supabase.

**Tech Stack:** Next.js 16 route handlers, `pg` via `src/lib/db/postgres.ts`, `googleapis` Sheets v4, Node test scripts on `scripts/lib/ts-harness.cjs`, Supabase migrations in `supabase/migrations/`.

**Spec:** `docs/superpowers/specs/2026-12-18-sheets-mirror-design.md`

## Global Constraints

- Branch `migration/supabase`, worktree `C:/Users/chris/aic/.worktrees/migration`. Production (`main`) is not touched.
- The mirror never writes to a live file before the rehearsal on copies passes. Writes are allowed only to spreadsheet IDs named in `MIRROR_SPREADSHEET_IDS` (comma list); every other ID is refused. `protectLiveSheets` stays for all other code.
- Cycle: every 10 minutes (a cadence of 5 to 15 minutes is acceptable); full reconcile nightly and on demand.
- A deleted record deletes its Sheet row, bottom-up inside a batch.
- Values must read back identical through the Sheets API with `FORMATTED_VALUE` (the format the app saw). Reuse `SHEET_COLUMNS[tab].columns`.
- Never overwrite formula columns of trackers (list comes from Task 1).
- Not mirrored and never written or deleted by the mirror: ScheduleCalendar, ReceiptItems_Accounting, DeliveryReceiptForm, ServiceInvoiceForm, PurchaseOrderForm, Config.
- Status is shown on an admin-only page. No email or phone alerts.
- Tests: `node --env-file=.env.local scripts/<test>.cjs`, copy `.env.local` into the worktree for a run and delete it after. Staging database tests use a unique actor and clean up.
- Windows: use `/` paths in scripts; files are CRLF, edit with a tool that preserves line endings.

## Review Focus

1. A bulk change (product rename, re-import: hundreds or thousands of dirty keys) must not exceed the Sheets write limits: cap rows per batch and spread the rest over later cycles (Task 5).
2. A record deleted and re-created in one cycle must update its row in place, not delete and append; a record created and deleted in one cycle must write nothing (Tasks 4, 5).
3. Two saves of one record in a cycle write only the latest values; a rolled-back save leaves no dirty key (Tasks 2, 5).
4. Sheets down, token revoked or HTTP 429: keys stay dirty, retry with growing delay, the app save is never affected (Task 5).
5. Cells that start with `=`, `+`, `-` or `@`, long text, and numeric or date text must read back unchanged, so write with `valueInputOption: "RAW"` and compare with `FORMATTED_VALUE` (Tasks 3, 7).

---

### Task 1: Inventory the live workbooks (read-only)

**Files:**
- Create: `scripts/mirror/inventory-live.mjs`
- Create: `docs/superpowers/migration/06-mirror-inventory.md`

**Interfaces:**
- Produces: `tmp/mirror/inventory.json` (git-ignored) shaped `{ workbooks: Record<MirrorWorkbook, { spreadsheetEnv: string; tabs: Record<string, { headerRow: number; columns: number; formulaColumns: number[]; extraTabs?: boolean }> }> }` and the committed `06-mirror-inventory.md`, which lists names and counts only: which tab lives in which workbook, each tracker's formula column letters, and any tab whose data does not start at row 2. Later tasks read the formula columns from it into `registry.ts`.

- [ ] **Step 1:** Write `inventory-live.mjs` (modelled on `capture-snapshot.mjs`, read-only scope). For every workbook ID in env (`GOOGLE_SHEET_ID_DATABASE`, `GOOGLE_SHEET_ID_FTI`, `GOOGLE_SHEET_ID_NEWFLOW`, the three tracker IDs, the Client Directory ID, `PROFORMA_SOURCE_ID` from `src/lib/proforma/tracker.ts`) call `spreadsheets.get` with `includeGridData` limited to rows 1 to 4 and record, per tab, columns whose row 2 to 4 cells have a `formulaValue`.
- [ ] **Step 2:** Run `node --env-file=.env.local scripts/mirror/inventory-live.mjs` from `C:/Users/chris/aic` (the key file path is relative). Expected: prints tab and workbook counts; writes `tmp/mirror/inventory.json`; no cell values printed.
- [ ] **Step 3:** Write `06-mirror-inventory.md` from the output. Check that every tab in `scripts/migration/schema-map.mjs` appears under exactly one workbook, and flag the tabs of FTI and Newflow that the importer never imported. Show Chris any flag.
- [ ] **Step 4:** Commit `scripts/mirror/inventory-live.mjs` and the markdown: `git add -- scripts/mirror/inventory-live.mjs docs/superpowers/migration/06-mirror-inventory.md && git commit -m "docs: inventory of the live workbooks for the mirror"`.

### Task 2: Capture changes with triggers

**Files:**
- Create: `scripts/migration/emit-mirror-triggers.mjs`
- Create: `supabase/migrations/20261219090000_sheets_mirror.sql` (generated plus hand-written tables)
- Create: `src/lib/mirror/registry.ts`
- Test: `scripts/test-mirror-capture.cjs` (npm `test:mirror-capture`)

**Interfaces:**
- Produces in `registry.ts`:
  - `type MirrorWorkbook = "database" | "clientDirectory" | "fti" | "newflow"`
  - `interface MirrorTab { tab: string; table: string; keyColumn: string; workbook: MirrorWorkbook; spreadsheetEnv: string; protectedColumns: number[] }`
  - `const SKIPPED_TABS: readonly string[]` (the six names in Global Constraints)
  - `function mirrorTabs(): MirrorTab[]` and `function mirrorTab(tab: string): MirrorTab` (throws on an unknown tab)
  - `keyColumn` is `SHEET_COLUMNS[tab].pk`, or `"id"` when the pk is null.
- SQL produced: tables `aic.mirror_dirty(tab text, key text, changed_at timestamptz default now(), primary key (tab, key))`, `aic.mirror_rows(tab text, key text, row_number integer not null, primary key (tab, key))`, `aic.mirror_state(tab text primary key, last_sync_at timestamptz, last_error text, attempts integer not null default 0, next_attempt_at timestamptz, last_reconcile_at timestamptz, last_reconcile jsonb)`; function `aic.mirror_mark()` used as `execute function aic.mirror_mark('<Tab>', '<keycol>')`; one `after insert or update or delete ... for each row` trigger per mirrored table. On a key change it marks both the old and the new key.

- [ ] **Step 1:** Write `test-mirror-capture.cjs` with these cases (staging database, one transaction rolled back through the harness): insert marks the key; update marks it once (still one row); delete marks it; a key change marks both keys; a rolled-back save leaves no row; every table named by `mirrorTabs()` has an `aic.mirror_mark` trigger (query `pg_trigger`); every `TABLES` entry of `schema-map.mjs` is either in `mirrorTabs()` or `SKIPPED_TABS`.
- [ ] **Step 2:** Run it: `node --env-file=.env.local scripts/test-mirror-capture.cjs`. Expected: FAIL (registry missing).
- [ ] **Step 3:** Implement `registry.ts` from `SHEET_COLUMNS` minus `SKIPPED_TABS`; take `workbook`, `spreadsheetEnv` and `protectedColumns` from a literal table filled in from Task 1's inventory (default `database`, `GOOGLE_SHEET_ID_DATABASE`, `[]`).
- [ ] **Step 4:** Implement `emit-mirror-triggers.mjs` to write the trigger block of the migration; hand-write the three tables and `aic.mirror_mark()` above it. Apply with `node --env-file=.env.local scripts/migration/apply-migrations.mjs`. Add the `test:mirror-capture` script to `package.json`.
- [ ] **Step 5:** Rerun the test. Expected: PASS. Also run `npm run test:db-transaction` to confirm saves still pass with the triggers.
- [ ] **Step 6:** Commit the files above: `git commit -m "feat(mirror): capture changed keys with triggers"`.

### Task 3: Render rows exactly as Sheets showed them

**Files:**
- Create: `src/lib/mirror/render.ts`
- Test: `scripts/test-mirror-render.cjs` (npm `test:mirror-render`)

**Interfaces:**
- Consumes: `mirrorTab`, `SHEET_COLUMNS` (`headers`, `columns`, keyed by header or `#<index>`).
- Produces:
  - `renderRows(tab: string, keys: string[]): Promise<Map<string, string[]>>` returns, for keys that exist, the row as an array in sheet column order (`headers.length` cells; unmapped cells as `""`). Missing keys are absent from the map.
  - `renderAll(tab: string): Promise<{ key: string; values: string[] }[]>` ordered by `source_row nulls last`, then `line_no`, then key.

- [ ] **Step 1:** Write the test: for every tab in `mirrorTabs()` (skip a tab absent from the snapshot), `renderAll(tab)` values equal the rows of `tmp/migration/snapshot-20261218/database.json` `formatted` for that tab (trimmed trailing empty cells), compared by key. Also a case with a cell value starting with `=` and a 2,000 character cell render unchanged. List every mismatching tab and column in the failure message.
- [ ] **Step 2:** Run it. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `render.ts` by building `select <key> as k, <sql per header...> from <table> where <key>::text = any($1)`; run through `dbQuery`. Rows come back as text.
- [ ] **Step 4:** Run until it passes. Each mismatch is a format gap in the generated SQL: fix in `scripts/migration/emit-sheet-columns.mjs` and regenerate, or add the tab to a documented exceptions list in the test with the reason.
- [ ] **Step 5:** Commit: `git commit -m "feat(mirror): render rows in the Sheets text format"`.

### Task 4: Plan a batch (pure) and renumber rows

**Files:**
- Create: `src/lib/mirror/plan.ts`
- Test: `scripts/test-mirror-plan.cjs` (npm `test:mirror-plan`)

**Interfaces:**
- Produces:
  - `interface BatchPlan { updates: { row: number; values: string[] }[]; appends: string[][]; deletes: number[] }`
  - `function planBatch(input: { rendered: Map<string, string[]>; dirtyKeys: string[]; rowOf: Map<string, number>; lastRow: number; protectedColumns: number[]; maxRows: number }): { plan: BatchPlan; rowAfter: Map<string, number>; deferredKeys: string[] }`
  - Rules: a dirty key found in `rendered` with a row is an update; found without a row is an append at `lastRow + 1` in key order; not found with a row is a delete; not found without a row is a no-op. `deletes` are sorted descending, and `rowAfter` shifts every row below a deleted row up by one. Cells in `protectedColumns` (0-based) are left out of updates. Keys beyond `maxRows` operations go to `deferredKeys` unchanged.

- [ ] **Step 1:** Write the test with these cases and exact assertions: update in place; append numbering (`lastRow` 10 gives rows 11, 12); delete of rows 3 and 7 yields `deletes` `[7, 3]` and a record that was on row 9 ends on row 7; created-and-deleted in one cycle yields an empty plan; deleted-and-recreated (key still in `rowOf`, found in `rendered`) yields one update and no delete or append; `protectedColumns [2]` removes cell index 2 from update values (as a skipped range, not a blank); `maxRows 3` with 5 operations defers 2 keys.
- [ ] **Step 2:** Run: `node scripts/test-mirror-plan.cjs`. Expected: FAIL.
- [ ] **Step 3:** Implement `plan.ts` (no I/O).
- [ ] **Step 4:** Run. Expected: PASS. Commit: `git commit -m "feat(mirror): plan batches and renumber rows"`.

### Task 5: Write window, worker and cycle

**Files:**
- Modify: `src/lib/googleSheets.ts` (add `withMirrorWrites`, and let `protectLiveSheets` consult it)
- Create: `src/lib/mirror/io.ts` (`SheetIO`), `src/lib/mirror/worker.ts`
- Create: `scripts/lib/fake-sheets.cjs` (in-memory workbook implementing the `SheetIO` contract, with `FORMATTED_VALUE` read-back)
- Test: `scripts/test-mirror-worker.cjs` (npm `test:mirror-worker`), `scripts/test-staging-sheets-block.cjs` (extend)

**Interfaces:**
- Produces in `googleSheets.ts`: `function withMirrorWrites<T>(run: () => Promise<T>): Promise<T>` using an `AsyncLocalStorage`; inside it `protectLiveSheets` lets write methods through only when the target `spreadsheetId` is in `MIRROR_SPREADSHEET_IDS`, otherwise it throws the existing "turned off" error.
- Produces in `io.ts`: `interface SheetIO { readTab(spreadsheetId: string, title: string): Promise<string[][]>; applyBatch(spreadsheetId: string, title: string, plan: BatchPlan): Promise<void> }` and `function sheetsIO(): SheetIO` (real implementation: updates through `values.batchUpdate` with `valueInputOption: "RAW"`, appends through `values.append`, deletes through one `deleteDimension` per row bottom-up, all inside `withMirrorWrites`).
- Produces in `worker.ts`: `interface CycleReport { tabs: Record<string, { updated: number; appended: number; deleted: number; deferred: number; error?: string }> }` and `function runMirrorCycle(options?: { tabs?: string[]; maxRows?: number; io?: SheetIO }): Promise<CycleReport>`. Default `maxRows` 500 per tab per cycle. Per tab it takes the dirty keys with `for update skip locked`, renders, plans, calls `io.applyBatch`, then updates `mirror_rows`, deletes the cleared `mirror_dirty` rows and sets `mirror_state` in one transaction. On a thrown error it keeps the keys, sets `last_error`, increments `attempts`, and sets `next_attempt_at` to now plus 2^attempts minutes capped at 60. Wrapped in `tryExclusive("mirror")`.

- [ ] **Step 1:** Extend `test-staging-sheets-block.cjs`: outside `withMirrorWrites` a write still throws; inside it a write to an ID not in `MIRROR_SPREADSHEET_IDS` throws and to a listed ID passes.
- [ ] **Step 2:** Write `test-mirror-worker.cjs` against the fake workbook, covering Review Focus 1 to 4: a save marks a key and one cycle writes it and clears the key; a 1,200-key change with `maxRows` 500 takes three cycles and leaves no key behind; an `applyBatch` that throws keeps every key, records the error and delays the next attempt, and a later good cycle writes them; a rolled-back save writes nothing; two cycles at once let one run and the other return immediately. Delete scratch rows in `finally`.
- [ ] **Step 3:** Run both. Expected: FAIL.
- [ ] **Step 4:** Implement `withMirrorWrites`, `io.ts`, `worker.ts`, `fake-sheets.cjs`. Add `MIRROR_SPREADSHEET_IDS` to the env reference in HANDOFF.md (names only).
- [ ] **Step 5:** Run both tests plus `npm run test:staging-sheets-block`. Expected: PASS. Commit: `git commit -m "feat(mirror): worker cycle with a mirror-only write window"`.

### Task 6: Seed row positions and reconcile

**Files:**
- Create: `src/lib/mirror/reconcile.ts`, `src/lib/mirror/seed.ts`
- Test: `scripts/test-mirror-reconcile.cjs` (npm `test:mirror-reconcile`)

**Interfaces:**
- Consumes: `renderAll`, `planBatch`, `SheetIO`.
- Produces:
  - `seedRowMap(tab: string, io?: SheetIO): Promise<{ matched: number; unmatched: number }>` reads the tab once and fills `mirror_rows` by matching the key column value of each Sheet row, from row 2; a Supabase record not found in the Sheet is left unmapped.
  - `reconcileTab(tab: string, io?: SheetIO): Promise<ReconcileResult>` with `interface ReconcileResult { compared: number; missing: number; extra: number; changed: number; moved: number; fixed: boolean }`. It reads the tab once, builds the expected sheet from `renderAll` and `mirror_rows`, and writes the corrections as one plan; it stores the result in `mirror_state.last_reconcile`.
  - `reconcileAll(io?: SheetIO): Promise<Record<string, ReconcileResult>>`, tabs in order, a failing tab recorded and not stopping the rest.

- [ ] **Step 1:** Write the test against the fake workbook: a clean tab reports zero differences; a changed cell, a missing row, an extra row and two swapped rows are each found and fixed, and a second pass reports all zeros; cells outside the mirrored columns of a tracker (`protectedColumns`) are not changed; a formula-looking value (`=1+1`) in Supabase reads back the same text.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement both modules. Reconcile compares cell by cell as strings after trimming trailing empty cells.
- [ ] **Step 4:** Run. Expected: PASS. Commit: `git commit -m "feat(mirror): seed row positions and reconcile tabs"`.

### Task 7: Trackers reuse the existing sync code

**Files:**
- Modify: `src/lib/serviceInvoiceTracker/sync.ts`, `src/lib/serviceInvoiceTracker/sheet.ts`, `src/lib/salesOrders/trackerWriter.ts`, `src/lib/proforma/tracker.ts`, `src/lib/proforma/service.ts`
- Create: `src/lib/mirror/trackers.ts`
- Test: `scripts/test-mirror-trackers.cjs` (npm `test:mirror-trackers`); keep `test:service-invoice-tracker`, `test:service-invoice-tracking` passing

**Interfaces:**
- Produces: `function mirrorTrackers(changed: { serviceInvoices: string[]; salesOrders: string[]; proformas: string[] }): Promise<{ serviceInvoices: TrackerSyncReport | null; salesOrders: number; proformas: number }>` which runs the three existing tracker writers inside `withMirrorWrites`, only for the changed documents.
- Changes: the early `return` that skips tracker sync on PostgreSQL is removed from `syncServiceInvoicesToTracker` and `syncSalesOrderToTracker`; their reads of invoices and sync records go through `sheetRowsForRange` on PostgreSQL; each tracker's spreadsheet ID comes only from env (`SERVICE_INVOICE_TRACKER_SPREADSHEET_ID`, `SALES_ORDER_DESTINATION_TRACKER_SHEET_ID`, new `PROFORMA_TRACKER_SPREADSHEET_ID` replacing the literal `PROFORMA_SOURCE_ID` when set) with no fallback to a live ID on PostgreSQL. `protectedColumns` for each tracker is the formula list from Task 1.

- [ ] **Step 1:** Write `test-mirror-trackers.cjs` against the fake workbook: a changed service invoice, sales order and proforma each land in its tracker with the exact cells today's writers produce; a formula column keeps its value; an unchanged document makes no write call; an unconfigured tracker ID throws a clear error instead of using a live ID.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Port the three writers as listed. Read each module first: only the PostgreSQL reads and the early returns change; the Sheets-mode path stays byte-for-byte.
- [ ] **Step 4:** Implement `trackers.ts`; the worker (Task 5) calls it after the table cycle with the keys it just wrote for `ServiceInvoices`, `SalesOrders` and `ProformaInvoices`.
- [ ] **Step 5:** Run the new test and the two existing tracker tests. Expected: PASS. Commit: `git commit -m "feat(mirror): sync trackers from changed documents"`.

### Task 8: Cron route, admin API and page

**Files:**
- Create: `src/app/api/jobs/mirror/route.ts`, `src/app/api/admin/mirror/route.ts`, `src/app/dashboard/admin/mirror/page.tsx`, `src/app/dashboard/admin/mirror/mirror-status-client.tsx`
- Modify: `vercel.json` (cron), the admin navigation entry where admin pages are listed
- Test: `scripts/test-mirror-routes.cjs` (npm `test:mirror-routes`)

**Interfaces:**
- Produces: `GET /api/jobs/mirror` (Bearer `CRON_SECRET`, same check as `/api/jobs/side-effects`) runs `runMirrorCycle()`; a call at 02:00 Manila time also runs `reconcileAll()`. `GET /api/admin/mirror` returns `{ tabs: { tab: string; workbook: string; pending: number; lastSyncAt: string | null; lastError: string | null; lastReconcileAt: string | null; lastReconcile: ReconcileResult | null }[] }`; `POST /api/admin/mirror` body `{ action: "run" | "reconcile"; tab?: string }`. Both admin handlers use `requireAuthenticatedSession` then `isAdminUser`, 403 otherwise.
- The page follows the table-page standard in memory (compact 11px, one Clear); it lists the same fields, with a Run now and a Reconcile now button per tab and an overall one.

- [ ] **Step 1:** Write the route test: no bearer gives 401; a non-admin gets 403; the admin GET lists every mirrored tab with a numeric `pending`; POST `run` returns a `CycleReport` (fake `io`).
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement the routes and the page. Read `node_modules/next/dist/docs/` for the route handler and page conventions of this Next version before writing (AGENTS.md).
- [ ] **Step 4:** Add the cron `{ "path": "/api/jobs/mirror", "schedule": "*/10 * * * *" }` to `vercel.json`. Note for Chris in the commit body: Vercel's Hobby plan may allow only daily crons; if so a scheduled GitHub Actions workflow calling the same URL with the bearer token is the fallback.
- [ ] **Step 5:** Run the test, `npx tsc --noEmit -p .`, and view the page on the dev server. Commit: `git commit -m "feat(mirror): cron route and admin status page"`.

### Task 9: Rehearsal on copies

**Files:**
- Create: `scripts/mirror/rehearse.mjs`
- Modify: `docs/superpowers/migration/06-mirror-inventory.md` (append the rehearsal result, counts only)

**Interfaces:**
- Consumes: copies of every workbook that Chris makes in Drive and whose IDs he gives as `MIRROR_SPREADSHEET_IDS` and the per-workbook env vars. This task is blocked until he provides them.
- Produces: a printed report per workbook: seed matched and unmatched counts, reconcile differences before and after.

- [ ] **Step 1:** Ask Chris for the copies' IDs. Do not continue without them, and refuse any ID equal to a live ID (`rehearse.mjs` checks against the live env values).
- [ ] **Step 2:** `rehearse.mjs` runs: `seedRowMap` for each tab, `reconcileAll` (expect it to write the full copy), then a staged change set (create, edit, delete a DR, an invoice, a company), `runMirrorCycle`, `reconcileAll` again (expect zero differences), and a deleted-row check.
- [ ] **Step 3:** Rollback trial: run the Sheets-mode build (`DATA_BACKEND` unset) on the copies and run `scripts/test-lookup-parity.cjs`-style reads for DR, invoices and companies; expected results equal Supabase's. Record each difference.
- [ ] **Step 4:** Fix what the rehearsal finds with a test first; commit. Append the result to the inventory document and commit.

### Task 10: Cutover checklist and handoff

**Files:**
- Modify: `HANDOFF.md`, `docs/superpowers/migration/06-mirror-inventory.md`

- [ ] **Step 1:** Add to the go-live checklist: set `MIRROR_SPREADSHEET_IDS` and the per-workbook IDs to the live files; take the final import and seed the row map together just before switching; run `reconcileAll` and require zero differences; enable the cron; keep the old Sheets-mode deployment ready for rollback; Supabase Pro or a keep-alive and daily backup (spec risk).
- [ ] **Step 2:** Run the full suite (`npm run test:mirror-capture`, `test:mirror-render`, `test:mirror-plan`, `test:mirror-worker`, `test:mirror-reconcile`, `test:mirror-trackers`, `test:mirror-routes`, then every other `test:*`). Expected: all pass except `test:sales-invoices` (fails on `main` too).
- [ ] **Step 3:** Commit and push: `git commit -m "docs: mirror cutover checklist"` then `git push origin migration/supabase`.
