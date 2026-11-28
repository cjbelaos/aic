# Standing decisions (Chris approved 2026-11-28). Supplement to the parallel-migration brief

Where this conflicts with the brief, this wins. The brief's **hard safety rules** always win over both. Resolve anything these rules cover yourself and keep going. Log each resolution in `04-codex-report.md` under **"Decisions made under standing rules"**, one line each: the module, what happened, which rule applied, and what you did. Stop only for the cases in §9.

## 1. Rulings already made
a. **`cont_25~r26`**: approved as done.
b. **`LOC-5` latitude**: class B (§2). The Sheets API returns coordinates rounded to the cell's display format, which can be fewer than six decimals. Replace the fixed six-decimal rounding for latitude/longitude with: count the decimals in the Sheets value, round the PostgreSQL value to that many, then require equality. Apply this to every coordinate field. Do not add an exception for one record. If LOC-5 still differs, it is class C, so stop. Print the ID and decimal count only, never the coordinates.

## 2. Parity mismatches: classify, then act
The "stop if an existing suite fails" rule covers suites you haven't modified. Comparisons you add to `test-lookup-parity.cjs` follow this table:
- **A. Documented import correction** (listed in `03-import-discrepancies.md` or the importer's `report.rekeyed` / `import_raw`: rekeys, literal "NULL" imported as null, nulled orphan references): add an exception for exactly those rows and fields, driven by that list rather than hand-typed where possible. All other fields must still match. Continue.
- **B. Representation artifact** (same value, different form: display rounding, "1,000" vs 1000, trailing zeros, "TRUE" vs true, blank vs null, timestamp format, whitespace): normalize **by field type** so every record benefits, never per record. Prefer fixing the PostgreSQL read so it returns what the Sheets parser expects. Change the comparison only when the Sheets value itself is lossy. Each normalization must be one a person could verify from the cell's format. Continue.
- **C. Real difference** (different record counts, missing or extra IDs, a value that still differs after A/B): **stop**. Report IDs and field names, no values.

## 3. Old-app bugs
- Sheets path: never change it, even when it is buggy.
- PostgreSQL path: copy the Sheets behaviour unless copying it would corrupt data or break a key (duplicate IDs, writing by row position, an allocator that reuses IDs, lost updates without a lock). In that case fix it minimally on the PostgreSQL path only and add a regression test. The contact allocator fix is the model.
- Bugs that only affect display or user experience: copy them and list them as follow-ups.

## 4. ID allocation
Allocate from the highest existing number, inside the module's advisory lock, never from `rowCount + 1`. Parse rekeyed IDs (`X~rN`). Add a test with a rekeyed input.

## 5. Deletes and foreign keys
Error `23503` becomes a clear user message (`postgresUsers.ts` pattern). Never cascade, never pre-delete children, never soft-delete in place of a delete. If a delete the business needs is blocked, note it and continue.

## 6. Files you may not edit
If a module needs a change in a protected file: (1) work around it cleanly inside your own module if you can, and record it. Otherwise (2) skip only that function. Leave its Sheets path as it is, add `// PostgreSQL: blocked on <file> (see report)`, describe the exact change you need, and continue with the batch. Stop only if more than one module in a batch is blocked.

## 7. Failing tests you didn't cause
When an existing suite fails, run it on a clean `git worktree` of `origin/migration/supabase`. If it fails there too, the failure was already there: record it and continue (don't fix it, except the Batch 4 handover-test fix). If it passes there, your change caused it, so fix your change. **Leftover rows: stop** (unchanged).

## 8. Routine calls (decide, record, continue)
- Return shapes, errors, empty results: copy the Sheets path exactly.
- Google side effects: skip them on PostgreSQL with the outbox comment and list them.
- Rebase conflicts: for protected files take `origin/migration/supabase`'s version. For your own files, resolve them and re-run the tests.
- Staging drift: report the IDs, don't change the test, and run the remaining comparisons for the report.
- Sheets lock wrappers: use an advisory lock with the same scope.
- Commit each module or small group once its tests pass. Don't hold finished work back because something else in the batch is stopped.

## 9. Stop and ask (only these)
1. A safety rule would be broken, or something would touch Google or production.
2. A class C parity difference.
3. A schema change is needed.
4. Leftover rows after a test run.
5. **Money, quantities, stock or approval statuses** (FTI, liquidation, PO, inventory, collections) differ in any way not covered by class A. Rounding money counts as a difference; don't normalize it without asking.
6. More than one module in a batch is blocked on protected files.
7. A requirement in the brief can't be met as written.

When you stop, commit finished, passing work first, then write in the report:
> **Decision needed:** one sentence. **Facts:** IDs, counts, field names (no row contents). **Options:** 2–3 with consequences. **Recommendation:** your pick and why.

Now apply ruling 1b, re-run parity, and continue Batch 1.