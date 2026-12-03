# Invoices, Handovers, Proformas and Rename on PostgreSQL: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staging saves document handovers, service and sales invoices, proforma invoices and bulk product renames to PostgreSQL, without changing production.

**Architecture:** Each existing module gets an `isPostgresBackend()` branch beside its Sheets code. Routes wrap saves in `runSave`; every save is one transaction under an advisory lock. Four stages, each pushed to staging after its tests pass.

**Tech Stack:** Next.js 16 (read `node_modules/next/dist/docs/` before changing app code), TypeScript, `pg`, Supabase project `aic` (schema `aic`), Node test scripts over `scripts/lib/ts-harness.cjs`.

**Spec:** [docs/superpowers/specs/2026-12-03-invoices-postgres-design.md](../specs/2026-12-03-invoices-postgres-design.md)

## Global Constraints

- Branch `migration/supabase`, worktree `C:/Users/chris/aic/.worktrees/migration`. Production (`main`) behaviour and every Sheets code path stay unchanged.
- No PostgreSQL path calls Google Sheets. Drive on staging may add files, never change or delete one (guard in `src/lib/googleSheets.ts`).
- Never write the invoice tracker, customer directory, proforma source tracker or Sales Order Tracker.
- Tests load app code only through `scripts/lib/ts-harness.cjs` (refuses Google). Database writes in tests run in rolled-back transactions. Never print row contents or secrets.
- The worktree has no `.env.local`. Run a PostgreSQL test as `node --env-file=C:/Users/chris/aic/.env.local scripts/<test>.cjs`. For the whole `npm run test:*` set, copy `.env.local` in and delete it afterwards. One suite at a time.
- Never run `setup:*`, `migrate:*`, `backfill:*`, `repair:*`, `apply:*` or `scans:*` scripts.
- Writes use `inTransaction(currentActor() ?? userId, …)`, `txQuery`, `upsertSheetRows(tab, headers, rows)` (it silently ignores unmapped headers and **overwrites** on key conflict).
- Browser saves send `requestId: crypto.randomUUID()`; routes use `runSave(session.userId, scope, body, handler)`.
- Locks: `pg_advisory_xact_lock(hashtext('aic:handovers' | 'aic:invoices' | 'aic:proforma' | 'aic:inventory'))`.
- Staging variables (Chris adds them on `aic-staging`; folder IDs are not secrets):
  - `SERVICE_INVOICE_SCAN_DRIVE_FOLDER_ID=166LGOl4qTL4Ukabnrk335OT0ccLQnCq_`
  - `SALES_INVOICE_SCAN_DRIVE_FOLDER_ID=1plwsjA8VqFSq9dhjesXg60q7A2fxyqp5`
  - `PROFORMA_DRIVE_FOLDER_ID=1JYj8NnDPQ0q3V1nBrFkIymUuP7okmTC_`
- Commits end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Push only at the end of a stage.

## Review Focus

1. Two saves with the same invoice number (double click, two users): one is refused with the "already exists" message and the first record is untouched. Task 3.
2. A draft promoted to a taken number: refused; the draft and its items are unchanged. Task 4.
3. Two invoices on one Sales Order saved together that jointly exceed the order total: the second is refused. Task 3.
4. An imported invoice in `TR_NUMBER` mode with old metadata: category or payment edits keep every existing metadata key. Task 5.
5. A batch handover naming a document that already has an entry: the whole batch is refused naming that document, nothing is created. **(my call)** The Sheets version appends a duplicate; staging's unique index forces a different behaviour. Task 1.

## Interim gates already on the branch (`0f3980f`, `30a73fe`)

| Gate | Fate |
|---|---|
| `syncSalesOrderInvoiceDiscounts` returns `{}` | **Replace in Task 3.** Left in place it silently skips discount allocation. |
| `syncSalesOrderServiceInvoiceReferences`, `syncSalesOrderDeliveryReferences`, `syncServiceInvoiceReportLink` | Replace in Task 6. |
| Sales Order Tracker, invoice tracker, `markReplacedScan`, Drive update/delete guard | Stay. |

When a gate is replaced, move its case out of `scripts/test-staging-google-gates.cjs` into the stage's PostgreSQL test.

## Stage procedure (referenced by Tasks 2, 7, 9, 11)

- [ ] Re-import staging from a fresh read-only snapshot: `node --env-file=C:/Users/chris/aic/.env.local scripts/migration/capture-snapshot.mjs`, then `import.mjs <snapshot-dir> --dry-run`, `import.mjs <snapshot-dir> --replace`, `verify-import.mjs`, `reconcile.mjs` (check each script's usage line first). This removes records made while trying staging.
- [ ] Run every `npm run test:*`; all pass. Run `npx tsc --noEmit -p .` and `npx eslint` on changed files.
- [ ] Push `migration/supabase`; ask Chris to try the stage on `aic-staging`. Wait for the result before the next stage.

---

## Stage 1: document handovers

### Task 1: Handover writes

**Files:** Modify `src/lib/documentHandoverSheets.ts`. Create `scripts/test-handover-writes-postgres.cjs`; add `test:handover-writes-postgres` to `package.json`. Follow the shape of `scripts/test-handover-postgres.cjs`.

**Interfaces:** Produces unchanged signatures, now working on PostgreSQL: `createDocumentHandovers(handovers, assignedBy, assignedByName): Promise<DocumentHandover[]>`, `ensureAutomaticDocumentHandover(input): Promise<{ outcome }>`, `returnDocumentHandovers(input)`, `receiveDocumentHandovers(input)`, `verifyDocumentHandovers(input)`, `unassignDocumentHandovers(input)`.

- [ ] Run the stage procedure's re-import and full test run first; expect all suites to pass before any change.
- [ ] Write failing tests, each in a rolled-back transaction:
  - `create adds one handed_over entry per input`
  - `create refuses a batch containing a document that already has an entry` (message contains the document number; count unchanged)
  - `automatic handover: created, then unchanged for the same holder, updated for a new one`
  - `automatic handover changes the holder of an entry received by After Sales` (outcome `updated`; this differs from `commitDocumentWithHandover` on purpose)
  - `automatic handover leaves a returned entry` (`already_returned`)
  - `receive, verify, unassign and return apply only from the same statuses as Sheets` (an id in the wrong status is left unchanged; `verify` by the receive-and-verify user also accepts `handed_over` and stamps both audits)
- [ ] Run: `node --env-file=C:/Users/chris/aic/.env.local scripts/test-handover-writes-postgres.cjs`. Expected: FAIL, "Test tried to use Google".
- [ ] Implement the PostgreSQL branches, under lock `aic:handovers`, updating rows `for update`.
- [ ] Run the new test and `test:handover-postgres`. Expected: pass.
- [ ] Commit `feat(db): document handover writes on PostgreSQL`.

### Task 2: Handover routes

**Files:** Modify `src/app/api/document-handovers/route.ts`, `[id]/route.ts`, `batch/route.ts`, `batch/{receive,return,unassign,verify}/route.ts`, `src/lib/services/document-handover.service.ts`, `scripts/test-pages-zero-sheets.cjs`.

**Interfaces:** Consumes Task 1.

- [ ] Remove `'document-handovers'` from `EXPECTED_REMAINING` and add `['document-handovers', 'DocumentHandover', 'id']` to `DETAILS`. Run `test:zero-sheets`; expected FAIL on `/api/document-handovers`.
- [ ] `GET /api/document-handovers` reads invoice rows with `sheetRowsForRange("ServiceInvoices!A2:I")` on PostgreSQL.
- [ ] Wrap each mutating handler in `runSave` (scopes `handover.create|return|receive|verify|unassign`); the service sends `requestId`.
- [ ] Add a test case: the same `requestId` posted twice to `batch` creates the entries once.
- [ ] Commit `feat(db): document tracker routes on PostgreSQL`, then run the **stage procedure**.

## Stage 2: service and sales invoices

All Tasks 3 to 7 modify `src/lib/invoiceRepository.ts` and test in `scripts/test-invoice-writes-postgres.cjs` (`test:invoice-writes-postgres`), running every case for both kinds where the kind allows it. Invoice header = tab `ServiceInvoices` / `SalesInvoices` (key `InvoiceNo`, column T `ManualCompletionData` is `jsonb`). Item tables have no primary key: replace them with delete by `invoice_no` plus insert with `line_no`, as `replaceDeliveryItemsPg` does in `src/lib/transactionItemSheets.ts`.

### Task 3: Create an invoice, with discount allocation

**Interfaces:** Produces, module-private:
- `readInvoiceRow(invoiceNo: string): Promise<string[] | undefined>` (21 cells A:U, either backend; use `findRecordRow`)
- `insertInvoice(row: (string|number)[], items: (string|number)[][]): Promise<void>` (plain insert: must fail on an existing number)
- `replaceInvoiceItems(invoiceNo: string, items: (string|number)[][]): Promise<void>`
- `writeInvoiceCells(invoiceNo: string, cells: Partial<Record<(typeof SERVICE_INVOICES_HEADERS)[number], string>>): Promise<void>`
- `syncSalesOrderInvoiceDiscounts(source)` keeps its signature and now allocates on PostgreSQL.

- [ ] Failing tests: `creates header and items`; `draft gets a DRAFT- number`; `duplicate number is refused and the first invoice is unchanged`; `a deleted invoice's number is still refused`; `an invoice exceeding the Sales Order total is refused, including after a first invoice in the same order`; `final service invoice creates its handover`; `final sales invoice with a PIC creates one`; `a failing sales handover leaves the invoice saved with trackerAssignmentWarning`; `an outdated PO/TR on the linked DR is corrected`; `discounts are re-allocated across the order's draft and created invoices`; `a failure after the header insert leaves nothing`.
- [ ] Run; expected FAIL on Google use.
- [ ] Implement the PostgreSQL path of `processServiceInvoice` in one transaction under `aic:invoices`. Service final invoices call `commitDocumentWithHandover`; sales invoices call `ensureAutomaticDocumentHandover` inside a nested `inTransaction` so its failure rolls back only itself. Catalog header setup is Sheets-only.
- [ ] `resolveDeliveryReceiptReferences` stays read-only for previews; the save updates `po_number`/`tr_number` on the DR itself when they differ.
- [ ] Port `syncSalesOrderInvoiceDiscounts` and remove its gate case.
- [ ] Run tests; pass. Commit `feat(db): create invoices on PostgreSQL`.

### Task 4: Edit, promote a draft, delete

**Interfaces:** Consumes Task 3 helpers. Produces `updateServiceInvoice` and `deleteServiceInvoice` on PostgreSQL.

- [ ] Failing tests: `edit replaces items`; `promoting a draft renames header and items to the paper number`; `promotion to a taken number is refused and the draft is unchanged`; `promotion without items keeps them under the new number`; `promoting a corrected copy updates the original's replacementInvoiceNo`; `cancelled, void and deleted invoices cannot be edited`; `delete sets status deleted`; `a paid invoice cannot be deleted`.
- [ ] Implement. Promotion order inside one transaction (item foreign key has no cascade): read items, delete them, update the header's `invoice_no`, insert items under the new number, update the original's metadata. Leave `service_reports.service_invoice_no` and fulfillments as the Sheets path does.
- [ ] Run; pass. Commit `feat(db): edit, promote and delete invoices on PostgreSQL`.

### Task 5: Category, payment, corrected copy, manual completion

**Interfaces:** Produces `updateServiceInvoiceCategory`, `updateServiceInvoicePayment`, `cancelAndCreateCorrectedServiceInvoice`, `completeServiceInvoiceManually`, `reverseManualServiceInvoiceCompletion`, `getServiceInvoiceManualCompletionRecord`, `ensureServiceInvoiceDocumentTrackerAssignment`, `recordServiceInvoiceScan` on PostgreSQL.

- [ ] Failing tests: `category edit keeps all other metadata keys on a TR_NUMBER invoice`; `payment label appends history`; `corrected copy cancels the original and links both`; `corrected copy repeated returns the same replacement`; `manual completion posts fulfillments and records them`; `reversal reverses them`; `a failed fulfillment post leaves the invoice metadata unchanged`; `scan record stores link, user and time`.
- [ ] Implement, each in one transaction under `aic:invoices`; fulfillments go through the existing `postFulfillments`.
- [ ] Run; pass. Commit `feat(db): invoice status operations on PostgreSQL`.

### Task 6: Writers from other modules

**Files:** Also modify `src/lib/deliverySheets.ts`, `src/lib/salesOrders/service.ts`, `src/app/api/service-reports/{route.ts,[id]/acknowledge/route.ts,[id]/pdf/route.ts,[id]/void/route.ts}`.

- [ ] Move the three remaining gate cases into failing behaviour tests: `Customer PO change updates linked DRs`; `…and direct service and sales invoices, but not TR_NUMBER or DR-linked ones`; `service report link writes report id and status`; `a failing discount allocation rolls back the Sales Order update`.
- [ ] Implement the three PostgreSQL branches (no PDF work). In `updateOrderImpl`, run the command and both discount syncs in one transaction on PostgreSQL.
- [ ] In the four service-report routes, await the link sync on PostgreSQL; log a failure without failing the request.
- [ ] Run; pass, plus `test:sales-order-commands-postgres` and `test:service-reports-postgres`. Commit `feat(db): linked invoice updates on PostgreSQL`.

### Task 7: Invoice routes and scan upload

**Files:** Modify `src/app/api/{service,sales}-invoices/**/route.ts`, `src/lib/services/service-invoice.service.ts` and the sales-invoice callers (find with `grep -rn "api/sales-invoices" src`).

- [ ] Failing tests: `upload-scanned without the folder variable answers 400 and uploads nothing`; `upload-scanned reads the invoice from the database and uploads into the configured folder` (fake Drive via harness override); `test-duplicate-items refuses on PostgreSQL`; `the same requestId creates one invoice`.
- [ ] Wrap create, edit, delete, category/payment, corrected copy and manual completion in `runSave`. Skip the `after(syncServiceInvoiceToTracker)` calls on PostgreSQL.
- [ ] `upload-scanned` (both kinds): folder from the kind's variable on PostgreSQL, same refusal wording as `deliveries/upload-scanned`; read the invoice with `findRecordRow`. Upload to Drive outside the transaction, then record.
- [ ] Run; pass. Commit `feat(db): invoice routes and scans on PostgreSQL`, then run the **stage procedure**.

## Stage 3: proforma invoices

### Task 8: Proforma storage and service

**Files:** Modify `src/lib/proforma/repository.ts`, `service.ts`. Create `scripts/test-proforma-postgres.cjs` (`test:proforma-postgres`).

**Interfaces:** Unchanged signatures `readProformaRawRows`, `readProformas`, `writeProforma`, `withProformaLock<T>(action: () => Promise<T>): Promise<T>`.

- [ ] Failing tests: `reads imported proformas with their items`; `draft saves`; `issue assigns the next number after the highest existing, at least PFI-020`; `a stale version answers 409`; `issued total over the Sales Order is refused`; `cancel`; `issuing writes no tracker and keeps sourceRow`; `a failed write leaves no number consumed`.
- [ ] Implement: reads via `sheetRowsByHeaders("ProformaInvoices", PROFORMA_HEADERS)` (confirm `ItemsJSON` and `SourceRow` round-trip against `schema-map.mjs`); `writeProforma` via `upsertSheetRows`; `withProformaLock` = transaction plus `aic:proforma`; `saveMirrored` only writes the proforma.
- [ ] Run; pass. Commit `feat(db): proforma invoices on PostgreSQL`.

### Task 9: Proforma routes and files

**Files:** Modify `src/app/api/proforma-invoices/**/route.ts`, `src/app/dashboard/proforma-invoices/proforma-invoices-client.tsx`, `scripts/test-pages-zero-sheets.cjs`.

- [ ] Failing tests: remove `'proforma-invoices'` from `EXPECTED_REMAINING` (set now empty), add `['proforma-invoices', 'ProformaInvoices', 'id']` to `DETAILS`; `file upload without PROFORMA_DRIVE_FOLDER_ID answers 400`; `a second upload creates a new file and never calls files.update`.
- [ ] Implement `runSave` on POST and PATCH; on PostgreSQL the files route requires the variable (no folder search or create) and always creates.
- [ ] Run; pass. Commit `feat(db): proforma routes on PostgreSQL`, then run the **stage procedure**.

## Stage 4: bulk product rename

### Task 10: Audit tables

**Files:** Create `supabase/migrations/<timestamp>_product_renames.sql` modelled on `20261201054515_product_replacements.sql`. Modify `scripts/migration/schema-map.mjs`; regenerate `src/lib/db/sheetColumns.generated.ts` with `emit-sheet-columns.mjs <snapshot-dir>`.

**Interfaces:** Produces `aic.product_renames` (key `rename_id`; `actor, started_at, finished_at, status, product_count, error`) and `aic.product_rename_rows` (`id` identity, `line_no, rename_id, sheet_name, row_number, column_name, old_value, new_value, applied_at`), mapped as optional tabs `ProductRenames` / `ProductRenameRows` with the headers in `src/lib/productRename/sheets.ts`.

- [ ] Add map entries; run `check-map.mjs <snapshot-dir>`; expected: no unmapped column for these tabs.
- [ ] Apply with `apply-migrations.mjs` (staging only); confirm both tables have row level security and the `audit_stamp` trigger, as the model migration does.
- [ ] Commit `feat(db): product rename audit tables`.

### Task 11: Rename on PostgreSQL

**Files:** Modify `src/lib/productRename/sheets.ts`, `service.ts`, `src/app/api/products/rename/route.ts`, `rename-preview/route.ts` if it reads Sheets, `src/lib/services/product-rename.service.ts`. Create `scripts/test-product-rename-postgres.cjs` (`test:product-rename-postgres`).

**Interfaces:** Consumes `applyCellEditsPg`, `readTabRowsPg` (`src/lib/productReplacement/postgres.ts`), Task 8.

- [ ] Failing tests: `preview reads from the database and writes nothing`; `apply renames document lines, Sales Order lines, issued proforma lines, then the product`; `a line changed since preview is skipped and the product keeps its old name`; `running the same list again finishes the job`; `audit rows record every change`; `status is completed although no tracker was resynced`.
- [ ] Implement. `applyCellEditsPg` throws on a changed cell where Sheets returns it as skipped: apply edits one at a time in nested transactions and collect the failures into `skippedEdits`. `resyncSalesOrderTracker` returns at once on PostgreSQL. Run the apply under `aic:inventory`; each product's edits are transactional, the overall run keeps today's partial reporting.
- [ ] Run; pass. Commit `feat(db): bulk product rename on PostgreSQL`, then run the **stage procedure**.
- [ ] Update `HANDOFF.md` and the KOS handoff.
