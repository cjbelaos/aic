# Invoices, handovers, proformas and product rename on PostgreSQL

Date: 3 December 2026. Branch: `migration/supabase`. Status: approved by Chris, 3 December 2026.

## Intent

The app is moving from Google Sheets to Supabase PostgreSQL. After this work, staging (`aic-staging`, `DATA_BACKEND=postgres`) can save service invoices, sales invoices, document handovers, proforma invoices and bulk product renames. Production (`main`, Google Sheets) behaves exactly as it does today.

## Goals

- Every save listed under "The four stages" writes to PostgreSQL on staging and calls no Google Sheets API.
- Each save is one transaction: it fully happens or not at all, and a retried request does not apply twice.
- The same business rules as today (billing limits, number uniqueness, custody rules, version checks).

## Non-goals

- Writing to the invoice tracker, customer directory, proforma source tracker or Sales Order Tracker. A later plan.
- PDF generation to Drive, quotations, and importing proformas from the source tracker on staging.
- Changing production behaviour, screens or business rules.

## Anti-goals

- Staging changing a live Google file: no Sheets writes, and no renaming or overwriting an existing Drive file.
- A staging save reported as failed or partial only because a tracker write was skipped.

## Approaches

| Approach | Trade-off |
|---|---|
| **Port inside the existing modules** (my call) | One copy of the rules; `invoiceRepository.ts` (about 1,700 lines) gains backend branches. |
| Separate PostgreSQL rewrite of invoices | Cleaner file, but two copies of billing rules while production still gets fixes. |

Items marked **(my call)** are decisions Chris has not made; please check them.

Delivery order: Chris chose **one plan in four stages**, each pushed to staging after its tests pass (over a single release, or two plans). Tracker writes: Chris chose to **leave them for a later plan** (over a test copy of the tracker, or recording them as pending).

## How every save works (existing project pattern)

- Branch on `isPostgresBackend()`. The Sheets path stays as it is.
- Routes that change data run through `runSave` (one transaction, signed-in actor, `requestId` replay); the browser sends a `requestId`.
- Reads use `sheetRowsForRange` / `sheetRowsByHeaders` / `findRecordRow`; writes use `txQuery` / `upsertSheetRows`. `upsertSheetRows` silently ignores unmapped headers, so check mappings.
- Concurrency: `pg_advisory_xact_lock(hashtext('aic:<module>'))`.
- Fire-and-forget calls (`void ...catch`) are awaited on PostgreSQL. **(my call)** A Sales Order update and its invoice discount re-allocation share one transaction. The Customer PO reference sync and the service report link sync have callers that do not use `runSave`; each runs in its own transaction after the main write, and a failure is logged without undoing that write, as today.

## The four stages

### 1. Document handovers

- Create (batch), receive, return, verify, unassign, and `ensureAutomaticDocumentHandover`.
- **(my call)** `ensureAutomaticDocumentHandover` keeps its own rules. They differ from `commitDocumentWithHandover`: it still changes the holder of an entry already received by After Sales. Do not merge the two.
- `aic.document_handovers` is unique on (document_type, document_number).
- `GET /api/document-handovers` reads `ServiceInvoices!A2:I` straight from Sheets; port it.

### 2. Service and sales invoices

- Create (draft and final), edit and draft promotion, category change, payment label, delete, cancel with corrected copy, manual completion and its reversal, scan upload.
- Invoice number uniqueness and the Sales Order billing limit are checked under one lock, `aic:invoices`, shared by both invoice kinds.
- **(my call)** A save whose DR holds an outdated PO or TR number corrects the DR in the same transaction, as Sheets does. Previews stay read-only.
- Draft promotion changes the invoice's primary key (`DRAFT-…` to the paper number). The item tables have a foreign key without cascade, so in the same transaction: remove the draft's item rows, rename the header, insert the items under the new number, and update the original invoice's `replacementInvoiceNo` when it is a corrected copy. **(my call)** `service_reports.service_invoice_no` and Sales Order fulfillments are left as the Sheets version leaves them.
- A failed automatic handover on a sales invoice stays a warning: it rolls back only itself (nested transaction).
- Other modules that write invoices must work too:
  - Sales Order edit: invoice discount re-allocation (`syncSalesOrderInvoiceDiscounts`). It is unguarded today, so a Sales Order edit on staging reaches for Google Sheets.
  - Customer PO change: update the linked DRs (`syncSalesOrderDeliveryReferences`, no PDF work) and direct invoices (`syncSalesOrderServiceInvoiceReferences`).
  - Service report save, acknowledge, PDF and void: the invoice's report link (`syncServiceInvoiceReportLink`).
- Invoice PDFs: nothing to do. Stored paper scans are never regenerated.

### 3. Proforma invoices

- Save draft, issue, edit issued, cancel, record files.
- `withProformaLock` creates a hidden tab in the live database spreadsheet; on PostgreSQL it is `aic:proforma` in the save's transaction.
- Numbers keep coming from the app's own proformas.
- `saveMirrored` on PostgreSQL saves only the proforma and keeps `sourceRow` unchanged. **Behaviour change on staging:** a tracker problem no longer blocks the save, and the "already in use on the tracker" check does not run.

### 4. Bulk product rename

- Preview and apply, including Sales Order lines (existing PostgreSQL command), document lines, issued proformas and the product name last.
- New tables for the `ProductRenames` and `ProductRenameRows` history (migration, schema map, regenerated columns, re-import).
- Edits are keyed by sheet row today. Reuse `applyCellEditsPg` from product replacement if its keys fit.
- Keep today's partial-failure reporting and "run the same list again" recovery. Skipped tracker resync is not a failure.

## Google gates on staging

| Where | On PostgreSQL |
|---|---|
| `syncServiceInvoiceToTracker` after invoice create, edit, delete, corrected copy | Not called. Tracker sync status stays empty. |
| `POST /api/service-invoices/tracker-sync` | Refuses with a clear message. |
| `prepareProformaTrackerWrite` | Not called. |
| Sales Order Tracker: Sales Order save and rename resync | Not called. **(my call)** It is a different tracker from the one Chris chose to defer. |
| `POST /api/service-invoices/test-duplicate-items` (fills the Google invoice template) | Refuses. |
| Invoice scan upload (folder IDs fixed in code) | Uses `SERVICE_INVOICE_SCAN_DRIVE_FOLDER_ID` / `SALES_INVOICE_SCAN_DRIVE_FOLDER_ID`; refuses if unset. |
| Proforma file upload | Requires `PROFORMA_DRIVE_FOLDER_ID`; never searches for or creates a folder. |
| Replacing any scan or file (invoice, proforma, and the already-working DR upload) | **(my call)** Always creates a new file; never renames or overwrites the previous one, which may be a live file on an imported record. |

## What Chris provides

- Two test Drive folders for invoice scans and one for proforma files, added as the variables above on `aic-staging`.
- Confirmation of which `GOOGLE_*` variable names exist on `aic-staging` (names only, never values). It should not have `GOOGLE_SHEET_ID_DATABASE`.

## Testing and done

- A PostgreSQL test per stage, through `scripts/lib/ts-harness.cjs` (refuses Google), in rolled-back transactions: each save, its failure rollback, a replayed `requestId`, and the staging gates.
- The zero-Sheets test ends with no remaining routes.
- Staging is re-imported before each stage's full test run, because records made while trying the app on staging fail the leftover-row checks. Stage 4 also re-imports after its migration.
- After each stage's push, Chris tries that stage on `aic-staging`.

## Left to the builder

File layout of new tests, helper names, SQL details, and whether a given write uses `upsertSheetRows` or direct SQL.
