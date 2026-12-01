# Bulk product rename — design

Status: draft for approval (2026-12-01)

## Intent and why
Product names were entered inconsistently (e.g. "SEMI AUTOMATED REPROCESSING SOLENOID VALVE 220V" vs "SEMI AUTO REPROCESSING SOLENOID VALVE 220V"). The user is cleaning the product page by hand. Some products only have a bad name; others have a twin record for the same item.

Data lives in Google Sheets, and several documents copy the product name into their own rows (PR lines store `productCode` + `productName`, DR lines store `description`, quotations, contracts, POs, etc.). Renaming only the product row would leave those copies stale. The corrected name must show on all documents (DR, contract, purchase request, sales order, quotation, PO, ...), including old/closed ones. A bad name is a data-entry error, not history.

## Goals
- Admin pastes a list of `product code -> new name`, sees a preview, confirms, and everything is renamed in one batch.
- The new name appears on the product row and on every document line that holds a copy of the old name.
- Every rename is logged old -> new so it can be traced or reversed.

## Non-goals
- Merging twin products. Twins keep using the existing product replacement flow, one pair at a time.
- Moving stock, changing product codes or IDs, or touching the stock ledger.
- Finding inconsistent names automatically.
- Bulk replace (batching the merge flow). Revisit after seeing how many twins exist.

## Anti-goals
- Overwriting a description a user deliberately edited by hand.
- Silently creating two products with the same name (that is a merge, not a rename).
- Partial application that leaves the product renamed but some documents stale without telling the admin.

## Constraints
- Next.js version differs from training data: read `node_modules/next/dist/docs/` before writing routes/pages (see AGENTS.md).
- Google Sheets I/O only; no DB transactions. Follow the pattern in `src/lib/productReplacement/` (snapshot read, `CellEdit` list, audit tab).
- Admin only, enforced server-side on every call (same check as the replacement routes).
- Sales Orders are written through `writeSalesOrderCommand` (versioned), not raw cell edits, as in replacement.

## Approaches considered
1. **Bulk rename now; twins use existing replacement (chosen by user).** Smallest; reuses tested merge path; twins stay manual.
2. One batch tool where each row is rename or replace-with-code. One workflow, but more to build, and replacement is built around inactive products so behaviour on active twins needs confirming.
3. Rename zero-stock twins to the same name. Rejected: leaves duplicate names in dropdowns and reports.

## Design
**Input.** Pasted text/CSV, one row per product: `product code, new name`. Keyed on code, not old name, because duplicates make old names ambiguous.

**Preview (no writes).** For each row: old name, new name, and every document line that would change, grouped by document type, with counts. Rows are classified:
- OK
- Blocked: unknown code
- Blocked: new name already belongs to another product (it is a merge; use replacement)
- Blocked: duplicate code in the list
- Needs confirmation: product has stock on hand (admin ticks an explicit confirm per row; stock is not touched)
- No-op: name unchanged

**What changes per OK row.**
- Product row `productName`.
- On each document sheet that copies the name (to be enumerated by the builder from the sheet readers; known so far: PurchaseRequestItems `productName`, DR line `description`, quotation details, contract items, PO items, customer prices, supplier products, sales order item snapshots): update the cell only if it currently equals the old name (after trim, case-insensitive). Cells with any other text are left alone and listed in the preview as "kept (custom text)".
- Sales Order snapshots go through the versioned command path.

**Apply.** One confirm applies all non-blocked rows. Result screen lists renamed products, counts per document type, and anything skipped or failed.

**Audit.** New `ProductRenames` sheet tab, one row per product per batch: batch id, timestamp, user, product id/code, old name, new name, count of cells edited. Cell-level edits (sheet, row, column, old, new) are stored so a batch can be reversed by a later tool.

**Where.** Admin-only page next to the product replacement UI; routes under `/api/products/rename-preview` and `/api/products/rename`; logic in `src/lib/productRename/` mirroring `productReplacement` (types, classify, sheets, service) so classification is unit-testable like `scripts/product-replacement-tests/`.

## Left to the builder
- Enumerate every sheet column that copies a product name; confirm each against the readers before editing.
- Batch size and Sheets API write chunking/rate limits.
- Exact UI layout, matching existing admin pages.
- Whether apply is all-or-nothing per product or per batch (suggest per product, with failures reported).

## Open risks
- Sheets has no transaction: a mid-batch failure leaves some products renamed. Mitigation: per-product apply plus the audit log; re-running the same list is idempotent because already-renamed cells no longer equal the old name.
- Cells matched by "equals old name" miss copies that were typed slightly differently; those show as "kept" in the preview.
