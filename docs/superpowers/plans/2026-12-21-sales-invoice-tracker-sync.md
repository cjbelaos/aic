# Sales Invoice → Accounting Tracker Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Copy every saved Sales Invoice from 2313 onward to the **Sales Invoice** tab of the INVOICE AND PAYMENT TRACKER, the way Service Invoices already reach their tab.

**Architecture:** Generalize the Service Invoice tracker copy (`src/lib/serviceInvoiceTracker/`) to take a "tracker tab" description. Sales supplies its own row rules (`src/lib/salesInvoiceTracker/`). In production (PostgreSQL) the Sheets mirror writes the tracker from a new `Tracker:SalesInvoices` queue; in Sheets mode the routes call the sync after saving.

**Tech Stack:** Next.js (see AGENTS.md: read `node_modules/next/dist/docs/` before writing route code), TypeScript, googleapis, PostgreSQL (Supabase), Node test scripts (`scripts/test-*.cjs`).

**Spec:** `docs/superpowers/specs/2026-12-21-sales-invoice-tracker-sync-design.md` (also read `docs/service-invoice-tracking.md`).

## Global Constraints

- Tracker spreadsheet `1izCz-qWLqLhAxOeUtn8qp11iLpdxRn3qnhxumutB43A`, Sales tab sheetId `355757038`. Header row is the same as the Service tab (`Category, Purchase Order No., Date, Invoice No., Customer Name, TIN, Address, Description, Classification, Total Amount`).
- First invoice copied: **2313** (`SALES_TRACKER_FIRST_INVOICE`). Numeric, non-draft only. Rows below are never read as candidates or written.
- Written columns only A, B, C, E, H, J (D only on a newly appended row). Never I, F, G, or K onward.
- Category priority: **Project > Treatment Package > Supplies/Consumables > Parts**. Consumables or Supplies writes exactly `Supplies/ Consumables` (with the space after the slash). Parts only when it is the sole category. No category → blank.
- Cancelled / void / deleted: B = `CANCELLED`; C, E, H, J blank; A keeps the invoice's category (deleted: the A last written, if any). A deleted invoice never written before is skipped.
- Description and Total follow Service (SO active lines else invoice lines; grand total after discount, before withholding).
- Never overwrite a row an accountant filled or edited ("need review"). Drafts never copied.
- The Service copy must behave exactly as before: `npm run test:service-invoice-tracker` and `npm run test:mirror-trackers` keep passing.
- On PostgreSQL a tracker file comes only from an environment variable (`configuredId`), never a live ID in code. Sales uses `SALES_INVOICE_TRACKER_SPREADSHEET_ID`, falling back to `SERVICE_INVOICE_TRACKER_SPREADSHEET_ID` (same file); sheet id env `SALES_INVOICE_TRACKER_SHEET_ID`, default 355757038; the Client Directory env is shared with Service.
- Production database changes (migration) are applied only after the owner confirms. Do not run any write against live Sheets or production from tests.

## Review Focus

- Invoice numbers `0802`, `2312`, `DRAFT-…`, non-numeric text: only ≥ 2313 numeric non-drafts are in scope (Task 1).
- Unknown or empty category lists, and categories in any order: blank or the priority winner, never a throw (Task 1).
- Cancelled invoice whose customer is missing from Companies, or deleted invoice with no prior write: must not fail or be written (Task 2).
- SalesInvoices column T already holds PIC metadata: recording `trackerSync` must keep `assignedPicUserId`, `assignedPicName`, `manualCategories` (Task 2).
- Service and Sales syncs running at the same moment write one spreadsheet: they must run one at a time (Task 2).
- A queue failure for one invoice must not stop the other invoices or fail the save (Task 3).

---

### Task 1: Sales row rules (pure functions)

**Files:**
- Create: `src/lib/salesInvoiceTracker/projection.ts`
- Create: `scripts/test-sales-invoice-tracker.cjs` (copy the `load()` helper and `test()` runner from `scripts/test-service-invoice-tracker.cjs`)
- Modify: `package.json` (add `"test:sales-invoice-tracker": "node scripts/test-sales-invoice-tracker.cjs"`)

**Interfaces:**
- Consumes (from `src/lib/serviceInvoiceTracker/projection.ts`): `TrackerProjection`, `ProjectionInput`, `normalizeInvoiceNo`, `toDateSerial`, `describeInvoice`.
- Produces:
  - `export const SALES_TRACKER_FIRST_INVOICE = 2313`
  - `export function isInSalesScope(invoiceNo: string, status: string): boolean`
  - `export function salesTrackerCategory(categories: readonly string[] | undefined): string`
  - `export interface SalesProjectionInput extends ProjectionInput { manualCategories?: readonly string[] }`
  - `export function projectSalesTrackerRow(input: SalesProjectionInput): TrackerProjection`
  - `export function cancelledSalesRowFromLastWritten(lastWritten: readonly (string | number)[]): TrackerProjection` (B `CANCELLED`, A kept from `lastWritten[0]`, others blank)

- [ ] **Step 1: Write the failing tests** in `scripts/test-sales-invoice-tracker.cjs`:
  - `isInSalesScope`: `('2313','created')` true; `('2312','created')` false; `('0802','created')` false; `('2313','draft')` false; `('DRAFT-1797235003413','draft')` false; `('2314','cancelled')` true.
  - `salesTrackerCategory` for each pair seen in the app: `['Project','Parts']`→`Project`; `['Supplies','Treatment Package']`→`Treatment Package`; `['Parts','Supplies']`→`Supplies/ Consumables`; `['Consumables','Supplies']`→`Supplies/ Consumables`; `['Consumables']`→`Supplies/ Consumables`; `['Parts']`→`Parts`; `['Treatment Package']`→`Treatment Package`; `[]`, `undefined`→`''`; `['Unknown']`→`''`; order-independent (`['Parts','Project']`→`Project`).
  - `projectSalesTrackerRow` created invoice 2313-like (`status:'created'`, `date:'2026-12-21'`, `poNo:'SJEM-101526'`, `manualCategories:['Consumables','Supplies']`, company `X`, one item `₱1000`): `a:'Supplies/ Consumables'`, `b:'SJEM-101526'`, `c:46377`, `e:'X'`, `h:` description, `j:1000`.
  - Cancelled with `['Project']` → `{a:'Project', b:'CANCELLED', c:'', e:'', h:'', j:''}`; cancelled with no categories → `a:''`. Status `void` same.
  - `cancelledSalesRowFromLastWritten(['Parts','P',46377,'X','d',5])` → `{a:'Parts', b:'CANCELLED', c:'', e:'', h:'', j:''}`.
- [ ] **Step 2:** Run `node scripts/test-sales-invoice-tracker.cjs`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `projection.ts` with the signatures above. Priority is a fixed ordered list checked with `includes`. `isInSalesScope` mirrors `isInScope` with the Sales first number. `projectSalesTrackerRow` reuses `describeInvoice`, `toDateSerial`, and `invoiceTotals` (from `../serviceInvoiceDiscounts.ts`) for the total.
- [ ] **Step 4:** Run the test script. Expected: all PASS.
- [ ] **Step 5:** Commit: `git add src/lib/salesInvoiceTracker/projection.ts scripts/test-sales-invoice-tracker.cjs package.json && git commit -m "feat(sales-invoices): tracker row rules"`.

---

### Task 2: Make the tracker copy work for either tab, and add the Sales sync

**Files:**
- Modify: `src/lib/serviceInvoiceTracker/sheet.ts` (take the tab's spreadsheet/sheet ids instead of the hard-coded Service ones)
- Modify: `src/lib/serviceInvoiceTracker/sync.ts` (generic engine; keep Service exports)
- Create: `src/lib/salesInvoiceTracker/sync.ts`
- Test: `scripts/test-sales-invoice-tracker.cjs` (sync tests), `scripts/test-service-invoice-tracker.cjs` (must still pass untouched)

**Interfaces:**
- Produces in `sync.ts`:
  - `export interface TrackerTab { metaKind: "service_invoice" | "sales_invoice"; dbTab: "ServiceInvoices" | "SalesInvoices"; dbRange: string; spreadsheetEnv: string[]; sheetIdEnv: string; defaultSheetId: number; label: string; isInScope(no: string, status: string): boolean; project(invoice: ServiceInvoiceSummary & { companyName: string; salesOrderLines?: … }): TrackerProjection; cancelledFromLastWritten(last: readonly (string|number)[]): TrackerProjection; load(): Promise<ServiceInvoiceSummary[]> }`
  - `export function syncInvoicesToTracker(tab: TrackerTab, only?: string[]): Promise<TrackerSyncReport>` (the existing `syncNow` body, tab-driven; the module-level `runExclusive` queue stays shared by both tabs).
  - `syncServiceInvoicesToTracker(only?)` and `syncServiceInvoiceToTracker(invoiceNo)` keep their signatures and call it with `SERVICE_TAB`.
- Produces in `salesInvoiceTracker/sync.ts`: `SALES_TAB: TrackerTab` (dbRange `SalesInvoices!A2:U`, spreadsheetEnv `["SALES_INVOICE_TRACKER_SPREADSHEET_ID","SERVICE_INVOICE_TRACKER_SPREADSHEET_ID"]`, sheetIdEnv `SALES_INVOICE_TRACKER_SHEET_ID`, default `355757038`, `load` = `getSalesInvoices`), `syncSalesInvoicesToTracker(only?)`, `syncSalesInvoiceToTracker(invoiceNo)` (never throws, same logging as Service).
- `readTrackerSnapshot(sheets, target?: { spreadsheetId: string; sheetId: number })` — Service defaults stay.

- [ ] **Step 1: Write failing sync tests** in `test-sales-invoice-tracker.cjs`, using the same fake Sheets client the Service sync tests use (`scripts/lib/fake-sheets-client.cjs`; copy how `test-service-invoice-tracker.cjs` wires `load()` mocks for `googleSheets`, `serviceInvoiceSheets`/`salesInvoiceSheets`, `companySheets`, `salesOrders/repository`). Assertions:
  - 2313 created → appended with `A='Supplies/ Consumables'`, `D='2313'`, outcome `added`; invoices 2251–2312 present in the store are never planned (no result entry, no write).
  - Re-run → `unchanged`.
  - Cancelled invoice 2314 (category Project, customer missing from Companies) → row `A='Project', B='CANCELLED'`, C/E/H/J blank, outcome not `failed`.
  - Deleted invoice never written → no result; deleted after a write → `CANCELLED` row with A kept from last write.
  - Row already holding other values for the same number → `needs_review`, row unchanged.
  - Metadata: after sync, `SalesInvoices!T` of the invoice still contains `assignedPicUserId` and `manualCategories` plus `trackerSync.status === 'synced'`.
  - Two syncs started together (Service + Sales) do not overlap (record call order in the fake; second starts after first ends).
  - New customer is appended to the Client Directory once.
- [ ] **Step 2:** Run `node scripts/test-sales-invoice-tracker.cjs`. Expected: new sync tests FAIL.
- [ ] **Step 3:** Refactor `sync.ts`: replace the hard-coded `INVOICES_RANGE`, `META_KIND`, `isInScope`, `projectTrackerRow`, `getServiceInvoices`, `ServiceInvoices!T` ranges, and `"ServiceInvoices!A2:T"` read with fields from the `TrackerTab`; the PostgreSQL meta reads/writes use `tab.metaKind`. Cancelled projection for deleted invoices uses `tab.cancelledFromLastWritten`. For cancelled/void/deleted invoices skip the "customer not in Companies" failure (only fail when the projection needs the name). Refactor `sheet.ts` so `readTrackerSnapshot` resolves ids via `configuredId` over the tab's env names (first non-empty wins) and `Number(process.env[sheetIdEnv] || default)`. Service values must resolve to exactly what they do today.
- [ ] **Step 4:** Implement `salesInvoiceTracker/sync.ts` (`SALES_TAB` uses `isInSalesScope`, `projectSalesTrackerRow` with `salesOrderLines` and the invoice's `manualCategories`, `cancelledSalesRowFromLastWritten`).
- [ ] **Step 5:** Run `node scripts/test-sales-invoice-tracker.cjs` (PASS), then `npm run test:service-invoice-tracker` (PASS, unchanged), then `npx tsc --noEmit` (no new errors).
- [ ] **Step 6:** Commit: `git add src/lib/serviceInvoiceTracker src/lib/salesInvoiceTracker scripts && git commit -m "feat(sales-invoices): copy Sales Invoices to the accounting tracker"`.

---

### Task 3: Trigger it on save (Sheets mode, mirror queue, migration)

**Files:**
- Modify: `src/app/api/sales-invoices/route.ts` (POST), `src/app/api/sales-invoices/[invoiceNo]/route.ts` (PUT, DELETE), `src/app/api/sales-invoices/[invoiceNo]/corrected-copy/route.ts`
- Modify: `src/lib/mirror/registry.ts` (`TRACKER_QUEUES.salesInvoices = "Tracker:SalesInvoices"`; `TRACKER_FEEDS` entries `SalesInvoices` parent `invoice_no` and `SalesInvoiceItems` parent `invoice_no`)
- Modify: `src/lib/mirror/worker.ts` (`TRACKER_SOURCES` + `TRACKER_TABS`; `SalesInvoiceItems` lookup `{ table: "aic.sales_invoice_items", keyColumn: "id", documentColumn: "invoice_no" }`; the default tracker-changes object gains `salesInvoices: []`)
- Modify: `src/lib/mirror/trackers.ts` (`TrackerChanges.salesInvoices`, `TrackerMirrorResult.salesInvoices: TrackerSyncReport | null`, a block identical to the Service one calling `syncSalesInvoicesToTracker`, failures `kind: "salesInvoices"`)
- Modify: `src/lib/mirror/status.ts` (add `"Tracker:SalesInvoices"` to `TRACKER_QUEUES`)
- Create: `supabase/migrations/20261221090000_mirror_sales_invoice_tracker.sql`
- Test: `scripts/test-mirror-trackers.cjs`, `scripts/test-sales-invoice-tracker.cjs`

**Interfaces:**
- Consumes: `syncSalesInvoicesToTracker(only?)`, `syncSalesInvoiceToTracker(no)` from Task 2.
- Produces: `mirrorTrackers({ …, salesInvoices: string[] })` result field `salesInvoices`; queue name `Tracker:SalesInvoices`.

- [ ] **Step 1: Write failing tests.** `test-mirror-trackers.cjs`: update `NONE` to include `salesInvoices: []` and the empty-result `deepEqual` (add `salesInvoices: null`); add a case where `salesInvoices: ['2313']` is added then `unchanged`, and one where a Sales sync failure reports `kind === 'salesInvoices'` without stopping a Service invoice in the same call. `test-sales-invoice-tracker.cjs`: a test that the worker's source table maps `SalesInvoiceItems` rows to their invoice (follow how the Service mapping is tested, if one exists; otherwise assert the exported mappings).
- [ ] **Step 2:** Run both scripts. Expected: FAIL.
- [ ] **Step 3:** Implement the mirror changes above. In the routes add, exactly like Service: `if (!isPostgresBackend()) after(() => syncSalesInvoiceToTracker(<no>))` on create (non-draft), update, delete, and for corrected copy both the original and replacement numbers. Read `node_modules/next/dist/docs/` for `after` before touching routes.
- [ ] **Step 4:** Write the migration: triggers `mirror_sales_invoices` and `mirror_sales_invoice_items` copied from `20261219110000_mirror_queue_triggers.sql` with queue `Tracker:SalesInvoices` (items trigger keyed by `id`, parent `invoice_no`), then seed the queue with the invoices already in scope: `insert into aic.mirror_dirty (tab, key, changed_at) select 'Tracker:SalesInvoices', invoice_no, clock_timestamp() from aic.sales_invoices where invoice_no ~ '^[0-9]+$' and invoice_no::int >= 2313 on conflict (tab, key) do nothing;`. Do not apply it; the owner applies it at rollout.
- [ ] **Step 5:** Run `node scripts/test-sales-invoice-tracker.cjs`, `npm run test:service-invoice-tracker`, `npm run test:mirror-trackers` (this one needs `.env.local` and a staging database — if it cannot run here, say so and run the other two plus `npx tsc --noEmit`).
- [ ] **Step 6:** Commit: `git add src supabase scripts && git commit -m "feat(sales-invoices): queue and trigger the tracker copy on save"`.

---

### Task 4: Admin button, API route, docs

**Files:**
- Create: `src/app/api/sales-invoices/tracker-sync/route.ts` (copy of the Service route calling `syncSalesInvoicesToTracker`; message "…from 2313 onward…")
- Modify: `src/components/service-invoice-tracker-sync.tsx` (props `endpoint: string`, `emptyText: string`; default to the Service values so the Service usage is unchanged)
- Modify: `src/app/dashboard/service-invoices/service-invoices-client.tsx` (line ~2227: render the button for both kinds, passing the Sales endpoint when `invoiceKind === "sales"`)
- Modify: `docs/service-invoice-tracking.md` (Sales section: start 2313, category priority, cancelled shape, env vars, Not-on-tracker badge, one-time rollout), `docs/SALES-INVOICES.md` (one line linking to it)

**Interfaces:** Consumes `syncSalesInvoicesToTracker`. Produces `POST /api/sales-invoices/tracker-sync` → `TrackerSyncReport` (admin only; 403 non-admin; 409 on PostgreSQL).

- [ ] **Step 1: Write the failing test** in `test-sales-invoice-tracker.cjs`: the Sales route returns 403 for a non-admin session and 409 on PostgreSQL (copy how Service route behaviour is tested, or mock `requireAuthenticatedSession`/`isAdminUser`/`isPostgresBackend` through `load()`).
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement the route, the component props, and the client change. The "Not on tracker" / "needs review" badge at `service-invoices-client.tsx:1138` already works for both kinds (shared `trackerSyncStatus`); verify it appears for a Sales row whose metadata says `failed`.
- [ ] **Step 4:** Write the docs.
- [ ] **Step 5:** Run `npx tsc --noEmit`, `npx eslint src/components/service-invoice-tracker-sync.tsx src/app/api/sales-invoices`, `node scripts/test-sales-invoice-tracker.cjs`, `npm run test:sales-invoices`, `npm run test:service-invoice-tracker`. Expected: all pass. Start the dev server (`npm run dev`), open the Sales Invoices page as admin, and confirm the **Sync to tracker** button shows (its click returns the 409 message on a PostgreSQL environment).
- [ ] **Step 6:** Commit: `git add src docs scripts && git commit -m "feat(sales-invoices): admin tracker sync button and docs"`.

---

### Task 5: Rollout and live check (owner confirms each step)

**Files:** `scripts/mirror/check-live.cjs` is read-only and may be extended with a Sales tab check; no other code.

- [ ] **Step 1:** Ask the owner to set `SALES_INVOICE_TRACKER_SHEET_ID=355757038` (and optionally `SALES_INVOICE_TRACKER_SPREADSHEET_ID`) in production, and to confirm the empty rows below row 666 on the tab already have column I and K onward pre-filled.
- [ ] **Step 2:** With the owner's go-ahead, apply `supabase/migrations/20261221090000_mirror_sales_invoice_tracker.sql` to the `aic` Supabase project.
- [ ] **Step 3:** After the next mirror run, read-only: confirm row for invoice 2313 exists on the Sales tab with the expected A/B/C/E/H/J, rows ≤ 2312 are unchanged against a copy taken before step 2 (read the tab's A:J before and after and diff), and `aic.mirror_dirty` has no remaining `Tracker:SalesInvoices` rows.
- [ ] **Step 4:** Update the KOS handoff (`C:\Users\chris\KOS\02 - Projects\Active\AIC\handoff.md`, replace not append).

## Self-review

- Spec coverage: row rules, start 2313, cancelled shape, never-touch rules → Task 1–2; triggers (routes, queue, migration, first-run copy of 2313) → Task 3; button/badge/docs → Task 4; first-run and live check → Task 5; Service unchanged → tests in Tasks 2–4.
- Names used across tasks: `SALES_TAB`, `syncSalesInvoicesToTracker`, `syncSalesInvoiceToTracker`, `salesTrackerCategory`, `projectSalesTrackerRow`, `cancelledSalesRowFromLastWritten`, `TrackerTab`, queue `Tracker:SalesInvoices`, `salesInvoices` in `TrackerChanges`.
