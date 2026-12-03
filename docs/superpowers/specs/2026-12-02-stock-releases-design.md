# Stock Releases (internal consumables to technicians) — Design

Date: 2026-12-02 · Size: project
Status: Merged to main (b8c9979) and pushed (2026-12-02); deployment check and browser walk-through done (confirmed by Chris 2026-12-03)

## Intent

Technicians are handed fittings and other small parts for piping, maintenance and PMS work. These
items are not sold to the client, carry no price and must not appear on the client's Delivery
Receipt (DR). Today they are listed on a scrap of paper, so stock on hand silently drifts and
nobody can say what went to which job. The business wants to record each hand-out, take it out of
stock, and see who got what and for which job.

Real example: 16 lines (45 pcs) of PVC fittings handed to Atillano Ordonez for the PMS of Allied
Care Expert Medical Center - Bohol (DR 4121). The items were left off the DR on purpose.

## Goals

- Record a release of items to a technician, with a purpose and optionally a customer and DR.
- Reduce stock on hand when the release is saved.
- One release list with filters, per-item totals and Excel export.
- A printable A4 release slip with no prices and optional signatures.

## Non-goals

- Returns or leftover accountability. A released item is consumed. Leftovers stay with the
  technician, so reports show what was **released for** a job, not what was installed.
- Prices, costs or valuation.
- Safety-stock approval, pending or draft releases.
- Required signature or scanned slip upload.
- Per-technician or per-job summary dashboards beyond the filtered list and totals.
- Changes to DRs, Service Invoices, Purchase Requests (including "From stock", which still does
  not move stock) or Contract Release counting.

## Anti-goals

- A release appearing on, or being billed through, any client document.
- A release taking stock below zero.
- Two simultaneous saves overdrawing a warehouse.
- Backdating a release to dodge the stock check, or deducting the same items twice.

## Constraints

- Google Sheets is the database on `main`. Adding the new tab changes the live sheet and needs
  Chris's OK at that moment.
- The Supabase migration is paused mid-flight (see Migration).
- Next.js version in this repo differs from common knowledge: read `node_modules/next/dist/docs/`.
- Tests must never touch live Google (`scripts/lib/ts-harness.cjs`).

## Approaches

- **A. Release header plus stock-log lines (picked).** New `StockReleases` tab for the header;
  each item is a `StockMovements` row. On-hand math and movement history pick it up; cancelling
  voids the rows, as transfers do. Cost: one new tab, one new movement type.
- **B. Separate header and item tabs, read as a second stock source.** Cleaner separation, but
  every balance, check and history path must learn another source, and two tabs to migrate.
- Ruled out: a no-charge DR (still a client document that takes a DR number and enters document
  tracking) and manual adjustments with a note (no technician/customer/DR to filter on, no slip).

Chris picked A.

## Decided by Chris

- Released means consumed; nothing comes back.
- Technician and purpose required; customer and DR optional.
- One release list with filters, item totals, Excel export.
- Printable slip; signature optional.
- Block below zero only. Using safety stock warns and saves, with no approval.

## Claude's proposals, for Chris to confirm

- A saved release cannot be edited. Cancel it (stock comes back) and enter it again.
- The warehouse is chosen on each release, never copied from the DR.
- Create and cancel: Operate level and above (Staff, Tech Admin, Manager and above, Super Admin).
  Everyone else can view, export and print.
- Purposes: PMS, Repair, Installation/Project, Technician restock, In-house maintenance, Other
  (note required).
- Technician is picked from the app's user accounts.

## Design

### Data

- New tab **`StockReleases`**:
  `ReleaseId | ReleaseNo | Date | WarehouseId | TechnicianUserId | TechnicianName | Purpose | CompanyId | DrNumber | Note | Status | CreatedBy | CreatedAt | UpdatedBy | UpdatedAt`.
  Status is `released` or `cancelled`. TechnicianName is a snapshot. CompanyId and DrNumber may be
  blank.
- Items are **`StockMovements`** rows: new type `RELEASE`, sourceType `RELEASE`,
  sourceId = ReleaseId, referenceNo = ReleaseNo, negative Qty, one row per product (the same
  product entered twice is merged). No new column.
- ReleaseNo: `REL-{yyyy}-{0001}`, per year of the release date (like `nextTransferNo`).
- `npm run setup:inventory -- --apply` creates the tab.

### Rules

- Only products in categories with Track inventory can be released. Anything uncounted is not
  something this feature can monitor.
- Quantity must be greater than 0; at least one line; date, active warehouse, technician and
  purpose required.
- Per product at the chosen warehouse, using the existing `checkLines` result:
  `blocked` → refuse the whole save and name each shortfall; `needs_approval` → warn
  ("uses N of safety stock") and save as `released`; `ok` → save.
- A product with no opening count there counts as 0 on hand, so it is blocked until counted.
- **Dated before the product's opening count** at that warehouse: that line is recorded but not
  deducted and not checked, with the same notice DRs show. (`computeBalances` already ignores
  such rows; `checkDrParts` already does the split.) This lets earlier hand-outs be recorded
  without double-deducting.
- Check and write run inside `withInventoryLock`.
- **Write order** (Sheets has no transactions; both writes inside the lock): header first, then
  movements. Never movements first. If the movement write fails, set the header to `cancelled`,
  void any movements that did land, and return the error. If that cleanup also fails, a
  `released` header with no active lines remains: the list marks it "Incomplete, cancel and
  re-enter". Partial failure must be visible and cancellable.
- **Do not copy the transfer save path.** Releases use `checkLines`/`checkDrParts` directly:
  `blocked` refuses, `needs_approval` only warns. Never call `resolveDocumentStatus`, which would
  send a safety-stock save to `pending_approval`.
- **Cancel:** sets the release to `cancelled` and voids its movements. Requires a confirm. A
  cancelled release stays listed, is excluded from totals, and cannot be reinstated.
- A line cannot be voided on its own from item history ("Cancel the release instead").
- **DR link:** optional, informational only. Choosing a customer narrows the DR choices to that
  customer's DRs; choosing a DR fills in its customer. Cancelled/deleted/void DRs are not
  offered. Later changes to the DR do not change the release. Releases never alter the DR.

### Screens

- **Sidebar → Inventory → Stock Releases** (`/dashboard/stock-releases`).
- **List:** Date, Release no., Technician, Purpose, Customer, DR, Warehouse, items (lines · pcs),
  Status. Filters: date range, technician, purpose, customer, warehouse, item search, show
  cancelled. Opening a row shows its lines, with Print and Cancel.
- **Totals:** quantity per product (with unit) over the filtered, non-cancelled releases. With an
  item search, totals and exported lines cover matching items only.
- **Export Excel:** the filtered result as two sheets, Releases (one row per line) and Item
  totals.
- **New release form:** header fields, then item rows with product search that make entering 16
  similar fittings quick. Product names must show in full, since "plain" and branded PVC variants
  look alike. Each row shows on hand at the chosen warehouse and flags shortfall or safety use
  before saving (reuse `/api/inventory/check` and `useStockCheck`, which already take a date). A shortfall points the user to Stock on Hand to enter a count.
- **Slip:** A4, company header following the transfer slip, release no., date, warehouse,
  technician, purpose, customer, DR, note, lines (qty, unit, item), "Released by" and "Received
  by" signature lines. No prices.
- Item movement history shows the type as "Release", labelled with the release number.

### Code touch points on `main`

- `src/lib/inventory/domain.ts`: `MovementType`, `sourceType`, access actions
  (`release:create`, `release:cancel` in the Operate set), `validateVoid`, `HistoryRow` source
  kind and `buildHistoryRows`, input validation.
- `src/lib/inventory/sheets.ts`: `rowToMovement` currently maps any unknown sourceType to
  `ENTRY`; it must recognise `RELEASE`, or releases could be voided line by line.
- `src/lib/inventory/service.ts`, `export.ts` (type label), `src/app/dashboard/inventory/page.tsx`
  (type label, void button, history link).
- New API routes under `src/app/api/inventory/releases`, new page, `app-sidebar.tsx`,
  page title, `scripts/setup-inventory-sheets.mjs`, `scripts/inventory-tests/`.

### Migration (Supabase, paused)

- `aic.stock_movements` stores type and source type as text. Check for any other constraint or
  mapping on `migration/codex-modules` before porting.
- Needs: a `stock_releases` table with row-level security and audit trigger like its siblings,
  sheet import mapping, the PostgreSQL branch of the new reads and writes, and the same
  `rowToMovement` handling.
- `domain.ts`, `sheets.ts` and `service.ts` in `src/lib/inventory` have PostgreSQL changes on
  that branch, so expect merge conflicts there.
- This feature is built on `main`; add it to the migration's list of features to port on merge.

### Testing and acceptance

- Release of 5 from 20 on hand → 15, shown in item history. Cancel → 20.
- 21 from 20 → refused, nothing written.
- 18 from 20 with safety stock 5 → warning, saved, on hand 2.
- Uncounted product → refused. Same product dated before its opening count → saved, not deducted.
- Two concurrent releases that together exceed stock → one refused.
- View-level user cannot create or cancel (API enforced).
- Totals ignore cancelled releases and respect filters.
- Existing DR, transfer, entry and approval behaviour unchanged (`npm run test:inventory`,
  `test:delivery-releases`, `tsc`).

## Rollout notes (for Chris)

- PVC cement and teflon tape are in tracked categories. Two pipe products found in the **Project**
  category (PEX pipe plumbing, PVC gray SCH60 pipe loop) are untracked, so they cannot be
  released unless moved to a tracked category (or Project is tracked) and counted.

- Chris confirmed (2026-12-02): the handwritten-sheet items came from **AZI**, were counted there
  **before** they were handed out, and are not yet recorded. So the ACE Bohol release is dated the
  hand-over date (on or after the 2026-12-01 count) and **deducts** from AZI. A release on the same
  date as the count deducts.
- Reading "P." on the sheet as the "PLAIN" products, 15 of its 16 lines had an opening count at
  AZI dated 2026-12-01 (read-only check, 2026-12-02).
- 90 ELBOW PLAIN 1/2" (4 pcs on the sheet) had no opening count. Enter its opening count as the
  quantity **before** the hand-over (what is on the shelf now plus the 4 released, assuming no
  other movement since), dated on or before the release date. The release then deducts the 4.

## Calls made while writing this up (Claude's, for Chris to check)

- The before-opening-count rule above (follows DRs, not transfers).
- Only tracked-category products can be released; no free-text items.
- No serial numbers on releases; products in serial-required categories can be released by
  quantity only.
- Future dates are not allowed.
- Release number format, DR/customer linking behaviour, export layout.

## Left to the builder

Layout details, component and route file names, product search interaction, filter persistence,
mobile layout (follow the existing list pattern).
