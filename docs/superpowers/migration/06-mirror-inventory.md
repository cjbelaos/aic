# Mirror inventory of the live workbooks

Captured 18 Dec 2026 with `scripts/mirror/inventory-live.mjs` (read-only scope; names and counts only, no cell values). Raw output is in `tmp/mirror/inventory.json` (git-ignored). Formula columns are those with a formula in rows 2 to 4, so a formula that exists only in row 1 or below row 4 is not seen.

## Which tab lives in which workbook

| Workbook | Env | Tabs | Mirrored |
|---|---|---|---|
| database | `GOOGLE_SHEET_ID_DATABASE` | 85 | 79 (all but Config, DeliveryReceiptForm, ServiceInvoiceForm, PurchaseOrderForm, ScheduleCalendar, ReceiptItems_Accounting) |
| fti | `GOOGLE_SHEET_ID_FTI` | 12 | none (see flags) |
| newflow | `GOOGLE_SHEET_ID_NEWFLOW` | 3 | none (see flags) |
| clientDirectory | `SERVICE_INVOICE_DIRECTORY_SPREADSHEET_ID` (default in code) | 9 | tab `Client Directory` through the tracker writer |
| salesOrderTracker | `SALES_ORDER_DESTINATION_SPREADSHEET_ID` | 9 | same file as clientDirectory (IDs are equal) |
| service invoice and proforma tracker | `SERVICE_INVOICE_TRACKER_SPREADSHEET_ID` (default in code), `PROFORMA_SOURCE_SPREADSHEET_ID` | 17 | tabs the three tracker writers target |

Every one of the 81 tabs in `scripts/migration/schema-map.mjs` appears under exactly one workbook, with these exceptions:

- `ProductRenames`, `ProductRenameRows`: in no workbook. They are `optionalTab` (created on first use), so the mirror must create the tab or skip when it is absent. Task 3 and Task 5 must handle an absent tab.
- `Toll Matrix Table`: in both database (77 columns) and fti (76 columns). The app reads the database copy (`src/lib/tollMatrix.ts`), so database is the mirrored one.
- `FTIRequests`: in both database (14 columns) and newflow (6 columns). The app reads the database copy (`RANGE_REQUEST` is `A2:N`).

## Flags for Chris

1. **FTI and Newflow workbooks are not mirrored.** Their other tabs (FTIentry, FTIList, FTIprint, Summary Jodillo/Jhon/Jerico, Report, Location Address, Love Gifts, INDIRECT TABLE, Copy of FTIList; Schedules, Itineraries) are not in the importer's schema map and the app does not read them. The plan keeps them out. Tell me if you want any mirrored.
2. **Sales Order Tracker and the Client Directory file are one workbook**, so a single `MIRROR_SPREADSHEET_IDS` entry covers both.
3. **The two Service/Sales Invoice Database 2026 tabs are hidden, 71 columns, mostly formulas.** The mirror must never write them.

## Formula columns (0-based index and letter) that the mirror must not overwrite

| Workbook / tab | Header row | Formula columns |
|---|---|---|
| database / MOA | 1 | E (4) Status |
| sales order tracker / Sales Order Tracker | 1 | Q (16) Actual Inventory, S (18) Lacking Qty, W (22) Time Elapsed |
| service invoice tracker / Sales Invoice | 1 | F (5) TIN, G (6) Address, K (10) VAT, L (11) EWT, M (12) Net Amount |
| service invoice tracker / Service Invoice | 1 | F (5), G (6), K (10), L (11), M (12), O (14) Balance, W (22) Aging, X (23) Days, Y (24) Month |
| service invoice tracker / Order w/o Invoice | 1 | F (5), G (6), U (20) Month |
| service invoice tracker / Database (hidden) | 1 | K (10) Customer Email, L (11) Customer Address |

Task 7 confirms which of these tabs the three writers target, and reads the exact index lists from `tmp/mirror/inventory.json` into `registry.ts`.

## Tabs whose data does not start at row 2

All mirrored database tabs have their header on row 1. Tabs with another header row are not mirrored: ServiceInvoiceForm (2, skipped), FTIentry (2), Report (2), FTIprint (4), Sales Order Entry (2), Dashboard (3).

## Build notes (18 Dec 2026)

- Tasks 1 to 8 are built and tested against the staging database and in-memory workbooks. The rehearsal on copies (Task 9) ran on 19 Dec 2026; its result is below.
- Not mirrored on purpose: Toll Matrix Table (positional grid), the FTI and Newflow workbooks, the six tabs the plan lists.
- A tab missing from a workbook (`ProductRenames`, `ProductRenameRows`) is created with its headers on the first write.
- Cell types: the rehearsal showed the live workbook holds numbers, booleans and dates as real values, so the mirror writes them that way (see the rehearsal result below).

## Rehearsal on copies (Task 9, 19 Dec 2026)

Copies of the Database (85 tabs), Sales Order Tracker and Client Directory (one workbook, 9 tabs) and Invoice and Payment Tracker (17 tabs, also the proforma tracker). The script is `scripts/mirror/rehearse.cjs` (phases preflight, dry, explain, types, seed, write, extras, staged, proforma, proformas, force). It refuses any ID that is a live ID, switches the write guard on before loading app code, and proves the guard refuses writes outside the mirror window. Counts only; no cell values are recorded here.

**First comparison of the staging database with the Database copy (80 mirrored tabs, nothing written):** 52 tabs identical; 28 differed. Differences by cause:

| Cause | Tabs and counts | Verdict |
|---|---|---|
| JSON columns formatted differently (PostgreSQL adds spaces and orders keys) | ManualCompletionData 349, ItemsJSON 25, DiscountSettings 136, SnapshotJSON 86, ResultJson 711, ChangedFieldsJson 436 cells; all but one are semantically equal | Harmless one-time rewrite |
| Timestamps without milliseconds in older rows | Products 250, SupplierProducts 255 | Harmless one-time rewrite |
| Number shown to 10 digits by Sheets | Companies 3, LocationAddresses 14 (latitude, longitude) | Fixed: compared as numbers |
| The text "NULL" in FTI detail cells | FTIDetails 54 TollFee, 50 FuelPrice, 37 Kilometer | Cleared by the mirror |
| Changes made after the snapshot | Users 4 (last login), DeliveryReceipts 5, DocumentHandover 5, Liquidations 1, ReceiptItems 11, one invoice | Drift; a final import before cutover removes it |
| Rows on the Sheet but not in the database | 216 in 14 tabs: StockMovements 40 (movements dated 18 Dec), DeliveryReceiptItems 129 (known orphans plus items of DRs made after the snapshot), Products 14, others 33 | Drift or orphans; see decisions |

**Findings fixed (commits 301dc2c, 9aa9eee):**
1. **Cell types (would have blocked cutover).** The live workbook stores numbers, booleans and dates as real values (for example Products.DefaultSellingPrice 932 numbers, 0 text). The mirror wrote everything as text. It now writes numbers as numbers and booleans as booleans (RAW), dates as entered (USER_ENTERED), everything else as text. After the write the same columns still hold numbers, booleans and dates; Vehicles test records came back as number, number and date serial.
2. **Reconcile never reached zero** for numbers Sheets rounds on display. Numbers now compare within 1e-9.
3. **A tracker row left alone on purpose was a failure.** 9 of the 25 proformas have a hand-typed description on the tracker (the other 16 are legacy rows with no source number). The writer refuses to overwrite them, which is intended, but the mirror kept the document queued and put the whole proforma queue into retry backoff. It is now a separate outcome (`leftAlone`): cleared from the queue, counted, no error.

**Result:** write phase fixed 78 of 80 tabs (2,355 changed cells, 1 missing row, 216 extra rows removed except the two tabs over the delete limit, which stopped as designed); after a forced reconcile of those two tabs a dry pass shows **0 missing, 0 extra, 0 changed on all 80 tabs**. Staged changes on Vehicles (3 created, 1 edited, 1 deleted, then removed): append, update and delete reached the Sheet, rows below the deleted one moved up, the row map matched the Sheet, a dry reconcile showed zero. The three tracker writers ran against the tracker copies: service invoice and sales order written, proforma left alone, queues empty.

**Rollback trial:** a snapshot of the reconciled copy was read the Sheets-mode way and compared with Supabase (`test-lookup-parity`): all reads identical. Two accepted differences: the duplicate contact id `cont_25` is now the corrected `cont_25~r26` and sits at the end of its tab, so that check compares in id order.

**Decisions for Chris before cutover:**
- The 106 orphan DR item rows (in the Sheet, parent DR missing) are deleted from the Sheet by a forced reconcile. Keep them, or let the mirror remove them?
- A document the tracker writer leaves alone is no longer visible as an error. A later change to one of the 9 hand-typed proformas in the app does not reach its tracker row (the Sheets build refused that save with an error). Keep that?

**Notes for cutover:** run no test suite against the production database (they reset row maps and queues; the rehearsal database needed a re-seed after each run). Take the final import first so drift and extras are gone; a first write only fixes what differs. The two JSON/timestamp normalisations rewrite thousands of cells once.

## Staging cutover rehearsal (19 Dec 2026)

Decisions (Chris): keep the 106 orphan DR item rows (the mirror leaves item rows whose DR does not exist, commit e31c4a1); accept that 9 hand-typed proforma tracker rows are never overwritten.

Sequence run against staging and the three copies: fresh read-only snapshot of the live Database workbook (81 tabs, 18,635 rows, 6 s), import with --replace (81 tables, 17,421 rows, 106 orphans excluded, 14 s, verify-import clean), seed (17,328 matched, 0 unmatched), write (109 missing, 15 changed fixed; about 6.5 min), dry check: 80 of 80 tabs clean. Staged create, edit and delete and the tracker writers pass; types check shows numbers and dates stored as values (Liquidations.ReturnDate: 5 text cells, MOA dates 4 text cells: live text, not mirror output).
Total rehearsal time excluding the write: about 1 minute; the first write after cutover takes about 6.5 min (paced reads).
