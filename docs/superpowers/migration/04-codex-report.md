# PostgreSQL module migration status

## Batch 1

Work is on `migration/codex-modules`, rebased onto `4c5c4cb`. All 31 existing npm suites cleared the pre-batch baseline. The default parity invocation skipped because the snapshot lives in the sibling AIC checkout. An explicit rerun against that snapshot passed all 19 existing comparisons. The staging check found zero delivery receipts with a null source row.

Implemented PostgreSQL department reads, creation, editing and deletion, plus lookup reads for payment terms, miscellaneous codes, vehicles, customer prices, company contacts, location addresses and user approvers. Department writes resolve the actor from the enclosing transaction or signed-in session and serialize ID allocation. The new batch suite first reproduced the Google calls, then passed all nine cases, including department audit and rollback checks.

Company contact creation, editing and deletion now run under the contact advisory lock. The existing API id resolves the contact in the ordered read, and SQL edits and deletes use its stored primary key. The regression suite observed the original allocator returning `cont_1` for a lone `cont_25~r26`, and the original update attempted Google access. After implementation all 12 batch tests and the existing contact ID suite passed. The rollback test edited and deleted the rekeyed record, verified its sibling survived, and checked creation, audit and rollback. The allocator reserves both numeric parts of imported rekeys.

Chris approved exposing the rekeyed primary key. The expanded parity test changes only the expected contact ID at snapshot row 26 from `cont_25` to `cont_25~r26` and compares every field of every contact. All 64 contacts passed. Departments, payment terms, miscellaneous codes, vehicles and customer prices also passed.

All 27 expanded parity comparisons passed with the approved coordinate rule. The parity harness reads the decimal count from the formatted snapshot cell, including trailing zeros, and rounds the PostgreSQL value to that precision. This covers location addresses, companies and customers. All 413 locations and 13 user approvers matched.

## Decisions made under standing rules

- Company contacts, §9.3. Chris instructed continuation after the orphan-link decision. The guarded refusal remains the approved staging behavior for an explicit clear on the imported orphan. Reassignment and unrelated edits continue to work.
- Positions and miscellaneous, §§4 and 5. Added PostgreSQL key-based writes with serialized position ID allocation and friendly foreign-key delete errors. Existing Sheets write paths remain in place.
- Payment terms, §4. Added PostgreSQL create and update under an advisory lock, with the highest stored numeric ID determining the next `PT` number. The rollback test verifies the actor audit and returned shape.
- User approvers, §5. Added key-based PostgreSQL creation and deletion with an actor-stamped transaction. A rollback test verifies the generated mapping, audit stamp and deletion.
- Vehicles, §4. Added PostgreSQL create, update and delete by vehicle key. The ID allocator runs under the vehicle advisory lock and reserves both the numeric ID and imported rekey row suffix. A rolled-back fixture verifies the allocation and audit stamps.
- Customer prices, §8. Added PostgreSQL create, update and deactivate under one advisory lock. Validation reads run serially inside the transaction because concurrent queries on its single client produce a `pg` deprecation warning. A rollback test checks the exact monetary amount, audit stamps and inactive status.
- Warehouses, §4. Added PostgreSQL create, edit and activation by business key while resolving the page's row-based ID through ordered rows. A rolled-back rekey fixture verifies highest-ID allocation and audit stamps.
- Product references, §4. Added PostgreSQL category and unit creation and editing by business key. Rolled-back rekey fixtures verify both ID allocators and audit stamps.
- Products, §4. Added PostgreSQL create, edit and deactivate by product key. Reads and validation run under the product advisory lock. A rolled-back rekey fixture verifies ID allocation, exact selling price and audit stamps.
- Supplier products, §4. Added PostgreSQL create, edit and deactivate by supplier-product key. A rolled-back rekey fixture verifies ID allocation, exact unit cost and audit stamps.
- Companies, §§3–5. Added PostgreSQL create, duplicate-name merge, update, delete and clear-all inside actor-stamped advisory transactions. Row-based page IDs resolve to business keys before writes. A rekeyed fixture verifies ID allocation and the rollback suite verifies merge, audit and physical deletion. Changing a company business key is rejected on PostgreSQL because it could break references.

- Location addresses, ??3?5. Added PostgreSQL create, duplicate-name merge, edit and physical delete, plus company provisioning, rename sync and link detachment. Row-based page IDs resolve to location business keys. A rekeyed fixture verifies allocation. The rollback suite verifies audit stamps and company linkage. An imported orphan link keeps its original display value during unrelated edits and refuses an explicit clear until a schema override is available.

- Company contacts, ?1a. Exposed the imported primary key for row 26 and compared every other field exactly.
- Location addresses, ?1b and ?2B. Replaced six-decimal coordinate rounding with snapshot display precision for all coordinate comparisons. LOC-5 matched at seven decimals.

- Company contacts, ??2A and 9.3. A rollback test on cont_50 confirmed an explicit unlink silently read back the imported companyId. Preserved the imported key on unrelated edits and made an unsuccessful clear roll back the entire edit pending a schema decision.

## Current status

Chris approved continuation with the narrow refusal for explicitly clearing the imported orphan contact link. The guard rolls back that edit. The module can still update other fields, reassign the contact, or delete it.

The latest complete run passed all existing npm test scripts, including expanded snapshot parity and the master-data PostgreSQL suite with 27 cases. TypeScript and changed-file ESLint passed. The staging leftover check returned zero delivery receipts with a null source row.

Batch 1's application paths and verification gate are complete. Batch 2 application paths and the verification gate are complete. No schema migration or protected-file edit was made.

## Batch 2 read progress

FTI request, detail, expense, leg, segment, user fuel and global fuel-price reads now use PostgreSQL. The shared toll matrix reader reads the `toll_matrix_rows` grid in row order, and both FTI toll entry points use it. Liquidation and receipt-item list reads also use PostgreSQL. The `test:fti-liquidation-postgres` staging harness exercises counts and joined FTI segments; the expanded snapshot parity suite compares FTI objects, the toll grid, all 116 liquidations and all 1,230 receipt items. Batch 2 writes, recalculation, returns, attendance, and field-work logs have since moved to PostgreSQL. PDF rendering and Drive export are recorded as an outbox follow-up.

The read-group commit gate passed all 33 `test:*` scripts sequentially with snapshot parity enabled, `npx tsc --noEmit -p .`, changed-file ESLint, and the zero leftover-delivery-receipts assertion.

## Decisions made under standing rules (Batch 2)

- FTI and liquidation reads, §8. Bypassed their short-lived Sheets caches on PostgreSQL so snapshot parity and fresh database reads cannot reuse Sheets results when backend mode changes in the test harness.
- Liquidation timestamps, §2B. One `updatedAt` comparison differed because the Sheets display was a wall-clock string while PostgreSQL held the instant represented by the snapshot's raw numeric serial. The parity harness now accepts timestamp display differences only when that row's raw serial resolves to the exact PostgreSQL instant; it applies to timestamp fields in every liquidation and receipt row. All other fields remain exact.
- Field-work logs, §8. Added ordered PostgreSQL reads and actor-stamped, keyed creation. The rollback suite verifies the new log is visible inside the transaction and absent afterward.
- Attendance, §8. Added actor-stamped PostgreSQL clock records with the existing Manila timestamp format. The rollback suite verifies the audit actor and that no record persists.
- Liquidation returns, §8. Added a row-locked PostgreSQL return save by liquidation primary key, retaining the requestor, approved-state, positive-return and evidence checks. The rollback suite verifies the stored return date, evidence link and audit actor. The return reader also passes snapshot parity.

The attendance, field-work and return group passed all 33 `test:*` scripts sequentially, including the zero leftover-delivery-receipts assertion, plus TypeScript and changed-file ESLint.

- FTI lock, §8. Replaced the Sheets lock on PostgreSQL with a transaction advisory lock. The rollback test observes the advisory lock in the current database session while the FTI callback runs. The acting user comes from the enclosing transaction or signed-in session.
- FTI recalculation, §3. Reused the existing calculation planner and applied its output to PostgreSQL by request and detail primary keys under the FTI advisory lock. A rollback fixture asserts exact fuel price, subtotal, request total, PDF pending fields and global setting. The PostgreSQL schema check is a no-op because the imported schema is already present; no DDL is run.

The FTI lock and recalculation group passed all 33 `test:*` scripts sequentially, TypeScript, changed-file ESLint and the zero leftover-delivery-receipts assertion.

- FTI request metadata, §8. Added keyed PostgreSQL writes for the file link, status, approval decision, approver identity, approval date/comment and PDF pending fields. Rolled-back fixtures verify each stored field and audit actor. The direct legacy FTIList export now returns on PostgreSQL; an outbox follow-up is needed to restore that Google side effect after cutover.

The FTI request-metadata group passed all 33 `test:*` scripts sequentially, TypeScript, changed-file ESLint and the zero leftover-delivery-receipts assertion.

- FTI withdrawal and delete, §§3 and 5. Added a keyed PostgreSQL withdrawal that clears approval fields. Draft deletion addresses the request primary key directly; a foreign key block gives a clear in-use error and preserves its children, while an unreferenced draft deletes. This deliberately follows the standing rule against pre-deleting children, even though the Sheets path physically removes them.

The FTI withdrawal and deletion group passed all 33 `test:*` scripts sequentially, TypeScript, changed-file ESLint and the zero leftover-delivery-receipts assertion.

- FTI details and expenses, §8. Added PostgreSQL replacement of a draft's detail rows and keyed expense appends under the existing FTI lock. The rollback suite verifies the old detail is removed, fuel subtotal and toll fee are exact, the expense code and amount persist, and the request total equals the exact component sum. The replacement path intentionally replaces its own detail set, as the Sheets path does; request deletion still refuses referenced children.

The FTI detail and expense group passed all 33 `test:*` scripts sequentially, TypeScript, changed-file ESLint and the zero leftover-delivery-receipts assertion.

- FTI immediate save, §8. Added PostgreSQL request creation and one-detail append with leg, segment and expense rows under the advisory lock. The rolled-back test checks uppercase itinerary, exact fuel and toll amounts, expense amount and the summed request total. Writes use the request control number and generated child IDs.

The FTI immediate-save group passed all 33 `test:*` scripts sequentially, TypeScript, changed-file ESLint and the zero leftover-delivery-receipts assertion.

- FTI detail edit and delete, §§3 and 5. The PostgreSQL edit retains the detail key, updates the detail and replaces its child lists by key; the rollback test verifies the new leg, segment, expense, fuel subtotal and request total exactly. A standalone detail delete refuses referenced children with a clear in-use message and deletes only unreferenced details, then recomputes the request total.

The FTI detail edit and delete group passed all 33 `test:*` scripts sequentially, TypeScript, changed-file ESLint and the zero leftover-delivery-receipts assertion.

- FTI full save and legacy submission, §8. Added keyed PostgreSQL full-request replacement, including detail, leg, segment and expense rows. Existing draft submission keeps the Sheets status gate; exact fuel, expenses and request total are checked in rollback. The legacy entry submission passes the resolved user ID into the same PostgreSQL full-save path.

The FTI full-save and legacy-submission group passed all 33 `test:*` scripts sequentially, TypeScript, changed-file ESLint and the zero leftover-delivery-receipts assertion.

- FTI PDF jobs, §8. Queue summaries read PostgreSQL request rows and queued jobs update PDF metadata by control number. The PostgreSQL processor skips PDF rendering and Google Drive export and returns the queue counts; that external effect needs an outbox follow-up. A rollback test confirms pending fields and no Drive call.

The FTI PDF job group passed all 33 `test:*` scripts sequentially, TypeScript, changed-file ESLint and the zero leftover-delivery-receipts assertion.

- Liquidation drafts, advances and receipt append, §8. Added actor-stamped PostgreSQL draft creation under an advisory lock, preserving the one-editable-draft rule for FTI-linked requests and unique drafts for “Other.” Advance edits check ownership and status. Receipt append validates before writing, stores the complete receipt row, and recomputes the parent total from gross amount when present. Rollback cases assert exact money and audit fields.

The liquidation draft, advance and receipt-append group passed all 33 `test:*` scripts sequentially, TypeScript, changed-file ESLint and the zero leftover-delivery-receipts assertion.

- Liquidation receipt replacement, status, approval, linkage, withdrawal and delete, §§5 and 8. Receipt replacement validates before changing child rows and stores the exact gross-amount total. Status and approval decisions persist by liquidation primary key with exact approval fields. FTI linkage reads the referenced request total and stores SQL null when cleared; the linkage check runs under the liquidation advisory lock. Withdrawal clears approval fields. Deletion refuses a draft with referenced receipts with a clear in-use message and deletes only an unreferenced draft. The Sheets path is unchanged.

The final liquidation group passed all 33 `test:*` scripts sequentially, including the 36-case rolled-back `test:fti-liquidation-postgres` suite, snapshot parity and the zero leftover-delivery-receipts assertion. TypeScript and changed-file ESLint passed.

## Batch 3 progress

The Batch 3 fetch and rebase found the shared branch unchanged, and the baseline passed all 33 existing `test:*` scripts sequentially. Purchase-request headers, items, links and PO status now read PostgreSQL through the existing row parsers. The new `test:purchasing-postgres` suite checks database counts; expanded snapshot parity matches all 13 requests, 54 items, zero links and 53 PO statuses field for field. Purchasing writes remain in progress.

- Purchase-request writes, §§4 and 8. Header and item saves now use primary keys and actor-stamped PostgreSQL transactions. Item replacement removes only omitted rows and refuses a foreign-key block; PO links retain existing IDs, allocate new IDs under an advisory lock, and rename by PO number. The PostgreSQL ID allocator includes imported `~rN` rekeys when finding the highest number. Rolled-back staging cases check the exact header version, item text, link quantity, audit actor, replacement and rename. PO generation and the other Batch 3 modules remain in progress.

- Purchase-order reads, §6. The header and status-history readers now use PostgreSQL rows. The protected canonical PO-item helper remains Sheets-only, so `purchaseOrderSheets.ts` maps those PostgreSQL item rows locally without editing the protected file. Snapshot parity matches all 53 purchase orders with items and both status-history entries exactly; the purchasing staging suite checks database row counts. PO writes remain in progress.

- Purchase-order writes, §§3 and 8. Draft creation, update/finalization, status history and soft delete now use actor-stamped PostgreSQL transactions under PO advisory locks. PO numbers auto-allocate under the year sequence lock; draft finalization creates the real PO key, moves item/status/link references and deletes the placeholder; no schema or migration was changed. The rolled-back purchasing suite verified exact totals, audit actors, item replacement, status change and deleted status. The PO PDF/Drive export remains a Google side effect and needs an outbox follow-up.

- Service-report reads and writes, §8. Service report, water-treatment detail, history, sequence and command reads now use PostgreSQL ranges; writes use actor-stamped transactions and keyed upserts. Report numbering remains under the existing sequence/advisory pattern, while the legacy Sheets lease cells are no-ops on PostgreSQL. The service-report suite passed create, update, delete, history, command, sequence and water-detail rollback cases. PDF/Drive/signature side effects remain Google follow-ups and need an outbox plan.

- Collections, §8. Scheduled collection and collection-history reads now use PostgreSQL ranges. Create, status update, delete and history logging use actor-stamped transactions and collection advisory locks; scheduled IDs continue as `sched_<number>`. The rolled-back collection suite verifies active-read counts, exact monetary/log data, status changes and physical deletion.

- Inventory writes, §8. Stock movement append/status, safety-stock upsert and transfer create/update now run in actor-stamped PostgreSQL transactions under the inventory advisory lock. Movement and transfer IDs retain the existing stable-ID sequences; transfer numbers remain `ST-YYYY-NNNN` and transfer items replace under the same lock. The rolled-back inventory suite verifies audit actors, void status, exact safety quantities and transfer item quantities. The existing inventory domain and lock suites passed.

## Batch 4

- Dashboard coverage: expanded `scripts/test-pages-zero-sheets.cjs` across static on-open routes for dashboards, master data, purchasing, inventory, collections, FTI/liquidation, reports, service reports, contracts and contract releases. The final staging run found 0 Sheets calls on migrated routes. Two routes remain: `/api/proforma-invoices` and `/api/document-handovers`. Permission-gated technician earnings and monthly-summary payload routes returned their expected 403 role boundary; their access routes returned 200.
- Handover test: repaired `scripts/test-document-handover-commit.cjs` by loading the real `src/lib/deliveryPrintForm.ts` module in the second loader. Added `test:document-handover-commit` to `package.json`. The repaired test passes.
- Contract period summary: no writes or schema changes were made. `contractPeriodSummarySheets.ts` remains derived/sheet-maintained; a future PostgreSQL view could join `aic.contract_items`, `aic.contract_releases` and period metadata, and expose the existing 17 summary columns. Chris must decide whether period summaries are generated by a view or materialized by a scheduled refresh.
