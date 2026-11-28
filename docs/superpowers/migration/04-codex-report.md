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

- Company contacts, ?1a. Exposed the imported primary key for row 26 and compared every other field exactly.
- Location addresses, ?1b and ?2B. Replaced six-decimal coordinate rounding with snapshot display precision for all coordinate comparisons. LOC-5 matched at seven decimals.

- Company contacts, ??2A and 9.3. A rollback test on cont_50 confirmed an explicit unlink silently read back the imported companyId. Preserved the imported key on unrelated edits and made an unsuccessful clear roll back the entire edit pending a schema decision.

## Decision needed

**Decision needed:** Should explicitly clearing an imported orphan company link be supported, or may staging reject that operation and require reassignment?

**Facts:** One imported contact, `cont_50`, has a null foreign key with an original `CompanyId` in `import_raw`. The audit trigger restores the original import metadata on every update. After an explicit clear, the same legacy ID reappeared on read inside the transaction. The probe verified rollback. No application field distinguishes an untouched orphan from a deliberately cleared link. Unrelated edits, reassignment to an existing company, and normal contact unlinks use the existing schema.

**Options:** (1) Accept the narrow refusal and continue Batch 1 without a schema change. (2) Have the schema owner add an explicit link override and update reads to honor it. That supports unlinking while preserving import lineage.

**Recommendation:** Accept the refusal for this one imported orphan unless staff need to leave it unassigned. The guard rolls back the complete edit and supports reassignment. The remaining Batch 1 writes await this decision.

All 31 pre-existing suites passed in sequence. Expanded parity used the sibling checkout?s snapshot. The new master-data suite covers allocator behavior, contact and department CRUD, rejected orphan unlink atomicity, and staging rollback. No schema migration or protected-file edit was made.
