# Sales Invoice → accounting tracker sync (design)

Status: draft for approval, 2026-12-21. Companion to `2026-11-23-service-invoice-tracker-sync-design.md` and `docs/service-invoice-tracking.md`.

## Intent

Accounting works from the **INVOICE AND PAYMENT TRACKER** (spreadsheet `1izCz-qWLqLhAxOeUtn8qp11iLpdxRn3qnhxumutB43A`). Service Invoices already reach its **Service Invoice** tab automatically. Sales Invoices must do the same for its **Sales Invoice** tab (sheetId `355757038`), so accountants stop retyping them and always see a new invoice, a corrected copy or a cancellation without asking.

## Goals

- Every saved Sales Invoice from **2313** onward appears on the Sales Invoice tab automatically (create, edit, corrected copy, cancel, void, delete), using the same safe rules as Service Invoices.
- 2313 (created 2026-12-21, the only invoice missing from the tab) is copied on first run.
- The Service Invoice copy behaves exactly as before.

## Non-goals / anti-goals

- Never touch rows below 2313. Rows 2251–2312 were typed by accountants and stay as they are (the old 2276 row, cancelled in the app but still showing ₱600,000 on the tab, is deliberately left; tell accountants).
- Never write column I (Classification) or anything in K onward; accountants pre-fill those. Never write D except on a newly appended row. F and G stay lookup formulas.
- Never overwrite a row an accountant filled or edited (same "need review" rule as Service).
- Not a payment ledger. Payment labels stay out of the tracker.
- Draft invoices are never copied.

## Findings that shaped this (live tab read-only, 2026-12-21)

- Same layout as the Service tab: A Category, B PO No., C Date, D Invoice No., E Customer, F TIN and G Address (formulas), H Description, I Classification, J Total, then accountants' columns. The header check in the Service code passes unchanged.
- App has 63 Sales Invoices; 60 are on the tab. Missing: 2313, draft, and test invoice 1234 (soft-deleted in production on 2026-12-21 at the owner's request; it was never on the tab).
- Tab category is one value (Project, Parts, Treatment Package, "Supplies/ Consumables"; some blank). App categories are multi-select (`manualCategories`: Project, Parts, Consumables, Supplies, Treatment Package).
- Cancelled rows on the tab (2274, 2298–2300, 2307) show B = `CANCELLED`, date, customer, description and total blank, category kept when there was one.
- In production (PostgreSQL) saves never write the tracker; the Sheets mirror does, from a per-document queue (`aic.mirror_dirty`, queue `Tracker:<kind>`), run right after each save and every 10 minutes. The admin "Sync to tracker" button returns 409 on PostgreSQL by design.

## Approaches considered

1. **Generalize the Service copy, add a Sales row builder (chosen).** `sheet.ts` is already generic (row finder, never-overwrite check, writer, Client Directory). Parameterize it by tab; Sales supplies its own row rules. One place to fix bugs. Cost: touching shared code, so Service tests must be re-run.
2. Parallel Sales module (copy-paste). Zero Service risk, but every fix twice, and drift.
3. One-off script for 2313. Does not meet "copy on every save".

## Design

### Row rules (Sales)

| Col | Value |
|---|---|
| A Category | Highest-priority app category: **Project > Treatment Package > Supplies/Consumables > Parts**. Consumables or Supplies writes `Supplies/ Consumables` (exact spelling of the tab, with the space). Parts only when it is the sole category. No category → blank. |
| B PO No. | The invoice's PO number, trimmed. |
| C Date | Invoice date as a Sheets date serial. |
| E Customer | Company name (new customers are appended to SALES ORDER TRACKER → Client Directory, never the tracker's own copy; 500-row import limit reported as need review). |
| H Description | Linked Sales Order's active lines, else all non-notation invoice lines, one per line. |
| J Total | Invoice grand total after discount, before withholding (same as Service). |
| Cancelled / void / deleted | B = `CANCELLED`; C, E, H, J blank; A keeps the category the invoice had (for a deleted invoice, the A last written, if any). |

Scope: numeric invoice numbers ≥ `SALES_TRACKER_FIRST_INVOICE = 2313`, non-draft. A deleted invoice never previously written is skipped (nothing to cancel).

### Parts

- **Tab config:** a small `TrackerTab` description (env names `SALES_INVOICE_TRACKER_SPREADSHEET_ID` / `SALES_INVOICE_TRACKER_SHEET_ID`, default sheetId 355757038, meta kind `sales_invoice`, first invoice, invoice reader, projection). `readTrackerSnapshot`, `planRow` and `applyTrackerWrites` take it instead of the hard-coded Service constants. Service passes its own values, unchanged.
- **Projection:** new `salesInvoiceTracker/projection.ts` (category priority, cancelled shape), reusing `describeInvoice`, `toDateSerial`, `normalizeInvoiceNo`, `invoiceTotals`.
- **Sync:** the existing `syncNow` loop made generic over the tab config; Sales reads `SalesInvoices` rows and `getSalesInvoices`. Tracker metadata: Sheets mode in `SalesInvoices!T` (key `trackerSync`, merged beside the existing PIC metadata, never replacing it); PostgreSQL in `aic.mirror_tracker_meta` kind `sales_invoice`.
- **Triggers:** Sheets mode: `after()` in the sales-invoice create, edit/cancel/delete and corrected-copy routes (as Service). PostgreSQL: new queue `Tracker:SalesInvoices` fed by the `SalesInvoices` and `SalesInvoiceItems` tabs in `mirror/registry.ts` and `mirror/worker.ts`, handled by `mirrorTrackers` in `mirror/trackers.ts`. A failure is recorded and retried by the queue; it never fails the save.
- **Admin button:** `POST /api/sales-invoices/tracker-sync` (admin only, 409 on PostgreSQL like Service) and the same **Sync to tracker** button and **Not on tracker / Tracker: needs review** badges on the Sales Invoices register (the register component is shared with Service).
- **Docs:** add a Sales section to `docs/service-invoice-tracking.md` and a line to `docs/SALES-INVOICES.md`.

### Safety

- All writes in PostgreSQL go through the mirror write window, as today. No new live Sheet IDs in code on PostgreSQL: both env vars are required there (`configuredId`).
- Rows 2251–2312 are below the start number and are never read as candidates.
- Before the first production run, confirm columns I and K onward are pre-filled in the empty rows below 666, since the writer appends after the last invoice number.

## Testing

- `npm run test:service-invoice-tracker` unchanged and passing (proves the refactor).
- New `npm run test:sales-invoice-tracker`: category priority (every combination seen in the app, including Consumables+Supplies, Parts+Supplies, Project+Parts, Supplies+Treatment Package, none), cancelled shape, scope (2312 skipped, 2313 in, drafts out), never overwrites hand-edited rows, appends after the last number, customer added to the directory, meta kept beside PIC metadata, `Supplies/ Consumables` spelling.
- `npm run test:mirror-trackers` extended for the Sales queue.
- Live check, read-only: after the first run, 2313 is the only new row and rows ≤ 2312 are byte-identical.

## Left to the builder

Exact function signatures, how `getSalesInvoices` exposes categories and the discount total, and the migration that adds the `Tracker:SalesInvoices` queue triggers (match how the Service queue's triggers were created).

## Calls made without asking (change if wrong)

- Description and Total follow Service's rules.
- Deleted invoices follow the cancelled shape.
- Same admin button, badges and retry behaviour as Service.
