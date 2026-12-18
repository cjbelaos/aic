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

- Tasks 1 to 8 are built and tested against the staging database and in-memory workbooks. Rehearsal on copies of the live files (Task 9) has not run; its result is appended here when it does.
- Not mirrored on purpose: Toll Matrix Table (positional grid), the FTI and Newflow workbooks, the six tabs the plan lists.
- A tab missing from a workbook (`ProductRenames`, `ProductRenameRows`) is created with its headers on the first write.
- Values are written RAW, so numbers become text cells; check accounting formulas during the rehearsal.
