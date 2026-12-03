# Bulk Product Rename Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin pastes `product code, new name` rows, previews every product and document line that would change, confirms, and the new name is applied everywhere the old name was copied, with an audit trail.

**Architecture:** Mirrors `src/lib/productReplacement/`: pure rules (`types.ts`, `classify.ts`) tested natively, a Sheets I/O module (snapshot read, cell writes, audit tabs), a service (`preview` / `apply`), two admin-only routes, and one dialog on the Products page. Sales Orders are written through the versioned `writeSalesOrderCommand`; everything else is raw cell edits.

**Tech Stack:** Next.js (read `node_modules/next/dist/docs/` before writing routes, per AGENTS.md), TypeScript, Google Sheets API, native-TS tests run via `tsc` + node (like `npm run test:product-replacement`).

**Spec:** `docs/superpowers/specs/2026-12-01-bulk-product-rename-design.md`

## Global Constraints

- Admin only, enforced server-side on every route via `requireAdminSession()` (`src/lib/auth/session.ts`).
- New names are trimmed and **uppercased** before use, because `addProduct`/`updateProduct` store `productName` uppercased (`src/lib/productSheets.ts`).
- Rows are keyed on product **code** (case-insensitive), never on old name.
- A name copy is changed only if it currently equals the old name (trim, case-insensitive). Anything else is kept and listed as "kept (custom text)".
- A row whose new name equals another product's current name (case-insensitive) is **blocked**; this is a merge and belongs to product replacement.
- Stock, ledger, product codes and IDs are never touched. A product with stock on hand needs an explicit per-row confirm.
- **Name copies, fully enumerated (verified in code).** Stored copies that must be renamed: `Products` name, `PurchaseRequestItems` name, `DeliveryReceiptItems` description, `QuotationDetails` description, `PurchaseOrderItems` description, `SalesOrderItems` (`ProductNameSnapshot` + `Description`), and `ProformaInvoices` item `productName` (JSON in the `items` column). Two projections must be re-synced after the writes: the Sales Order Tracker (`syncSalesOrderToTracker`) and the Proforma source tracker (`prepareProformaTrackerWrite`). **Not copies, no work needed:** contract releases (`contractReleases/ledger.ts`, `source.ts`), inventory and delivery sources (`inventory/service.ts`, `deliverySources.ts`) look the name up live from `Products`; Contract/Customer-price/Supplier-product rows store IDs and codes only.
- Sales Order writes use `writeSalesOrderCommand` directly. Its only guard is the version check; the "closed or cancelled orders cannot be edited" rule lives in `salesOrders/service.ts`, so closed orders can be renamed. A version conflict is reported as a failure and the run is `partial`.
- Pure files (`types.ts`, `classify.ts`) import nothing via `@/` aliases and use `.ts` extensions in relative imports, so native tests can load them.
- No DB transaction exists: apply per product, report failures, never report success on a partial run. Re-running the same list must be idempotent.

## Review Focus

- A name containing a comma (`VALVE, 220V`) must not be cut at the comma: split each pasted line on the first tab or first comma only.
- Blank lines, a header row (`code,new name`), duplicate codes in the list, empty new name, unknown code: each becomes a row-level result, never a thrown error that hides the other rows.
- New name differing from the old only by case/spacing is a no-op, not a blocked "name taken by another product" (it matches itself).
- A hand-edited DR/quotation/PO description must survive untouched.
- One Sales Order that rejects the write (closed, version conflict) must not stop other products or other tables; it is reported as failed and the run status is `partial`.

---

## File Structure

- Create `src/lib/productRename/types.ts`: pure types.
- Create `src/lib/productRename/classify.ts`: pure parse + plan rules.
- Create `src/lib/productRename/sheets.ts`: Sheets reads, writes, audit tabs.
- Create `src/lib/productRename/service.ts`: `previewRename`, `applyRename`.
- Create `src/app/api/products/rename-preview/route.ts` and `src/app/api/products/rename/route.ts`.
- Create `src/lib/services/product-rename.service.ts`: axios client.
- Create `src/components/product-rename-dialog.tsx`; modify `src/app/dashboard/products/page.tsx` (admin-only button + dialog).
- Create `scripts/product-rename-tests/{tsconfig.json,run.ts,classify-test.ts}`; modify `package.json`.

### Task 1: Pure rules (parse + plan) with tests

**Files:**
- Create: `src/lib/productRename/types.ts`, `src/lib/productRename/classify.ts`
- Create: `scripts/product-rename-tests/tsconfig.json` (copy `scripts/product-replacement-tests/tsconfig.json`, change `outDir` to `../../tmp/product-rename-tests/out` and `include` to the two new lib files), `scripts/product-rename-tests/run.ts`, `scripts/product-rename-tests/classify-test.ts`
- Modify: `package.json` (add `"test:product-rename"` mirroring `test:product-replacement`, paths swapped)

**Interfaces:**
- Produces (`types.ts`):
  - `RenameRequestRow { line: number; code: string; newName: string; confirmStock: boolean }`
  - `RenameProduct { productId; productCode; productName; status: "active"|"inactive"; rowNumber: number; onHand: number }`
  - `NameCopy { kind: "purchaseRequestItem"|"deliveryItem"|"quotationDetail"|"purchaseOrderItem"|"salesOrderItem"|"proformaItem"; sheet: string; rowNumber: number; column: string; productId: string; productCode: string; value: string; documentId: string; documentNo: string; itemId?: string }` (for `salesOrderItem`, `column` is `"ProductNameSnapshot"` or `"Description"`, `rowNumber` is 0, `itemId` is the SalesOrderItemId; for `proformaItem`, `documentId` is the proforma `id`, `itemId` is the line's `salesOrderItemId`, `productId` is resolved from that Sales Order item or empty, `column` is `"productName"`, `rowNumber` is 0)
  - `RenameSnapshot { products: RenameProduct[]; copies: NameCopy[]; salesOrderVersions: Record<string, number> }`. A proforma line with no resolvable product belongs to the product whose old name it equals, only if exactly one product in the batch has that old name.
  - `RenameRowStatus = "ok" | "noop" | "needs_stock_confirm" | "blocked"`
  - `RenameRowResult { row: RenameRequestRow; status: RenameRowStatus; reason: string; productId: string; oldName: string; newName: string; changes: NameCopy[]; kept: NameCopy[] }`
  - `SalesOrderRenameEdit { salesOrderId: string; expectedVersion: number; items: { itemId: string; productNameSnapshot?: string; description?: string }[] }` and `ProformaRenameEdit { proformaId: string; lines: { salesOrderItemId: string; oldName: string; newName: string }[] }`
  - `RenamePlan { rows: RenameRowResult[]; cellEdits: CellEdit[]; salesOrderEdits: SalesOrderRenameEdit[]; proformaEdits: ProformaRenameEdit[] }` where `CellEdit` is redefined identically to `productReplacement/types.ts` (`{ sheet; rowNumber; column; oldValue; newValue }`) so this file stays self-contained.
- Produces (`classify.ts`):
  - `parseRenameInput(text: string): RenameRequestRow[]` splits each non-blank line on the first tab, else first comma; skips a header line whose first cell is `code` or `product code` (case-insensitive); a trailing `confirm` third cell is not supported, confirm comes from the UI; `confirmStock` is false here.
  - `planRename(snapshot: RenameSnapshot, rows: RenameRequestRow[]): RenamePlan`

- [ ] **Step 1: Write failing tests in `classify-test.ts`** using `node:assert/strict`, a small `snapshot()` fixture (two products `P-1` code `VALVE-A` name `SEMI AUTOMATED VALVE` onHand 0, `P-2` code `VALVE-B` name `SEMI AUTO VALVE` onHand 0; one `P-3` with onHand 5; copies for P-1: a PR item name equal to old name, a DR `description` equal to old name, a DR `description` `"custom text"`, a quotation description equal to old name in lowercase, a PO item description, an SO item with both fields equal, a proforma line linked to that SO item with name equal to old name, and a proforma line with a custom name), and these tests by name:
  - `parseRenameInput keeps commas inside the new name`: `"VALVE-A, SEMI AUTO VALVE, 220V"` gives code `VALVE-A`, newName `SEMI AUTO VALVE, 220V`.
  - `parseRenameInput accepts tab-separated paste and skips header and blank lines`.
  - `ok row uppercases the new name and lists every matching copy as a change`: `newName` `"semi auto valve 220v"` gives `status "ok"` and `newName "SEMI AUTO VALVE 220V"`.
  - `copies that differ from the old name are kept, not changed`: the `"custom text"` DR copy lands in `kept` and produces no cell edit.
  - `case-insensitive match on old name`: the lowercase quotation copy is a change.
  - `new name equal to another product is blocked`: renaming `VALVE-A` to `"semi auto valve"` is `blocked` with a reason naming `VALVE-B`.
  - `same name differing only by case is noop`.
  - `unknown code, empty name and duplicate code are blocked per row without throwing`; the second duplicate row is the blocked one.
  - `product with stock needs confirmation unless confirmStock is true`.
  - `cellEdits cover the Products row (sheet Products, column C) plus non-Sales-Order copies; salesOrderEdits group items by order with expectedVersion from the snapshot`.
  - `proforma lines whose name equals the old name become proformaEdits; custom-named proforma lines are kept`.
  - `a blocked or noop row produces no edits`.
  - `second run on renamed data is all noop` (build the snapshot after applying edits).
- [ ] **Step 2: Run** `npm run test:product-rename`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** `types.ts` and `classify.ts` per the signatures. Matching rule for a copy belonging to a product: `copy.productId === product.productId`, or `copy.productId` empty and `copy.productCode` equals the product code (case-insensitive). The Products-row edit is `{ sheet: "Products", rowNumber: product.rowNumber, column: "C", oldValue, newValue }`. Blocked-name check compares against every other product's current name, plus names claimed earlier in the same batch by an `ok` row.
- [ ] **Step 4: Run** `npm run test:product-rename`. Expected: `All product-rename tests passed.`
- [ ] **Step 5: Commit** `git add src/lib/productRename scripts/product-rename-tests package.json && git commit -m "feat(products): bulk rename rules and tests"`

### Task 2: Sheets I/O

**Files:**
- Create: `src/lib/productRename/sheets.ts`

**Interfaces:**
- Consumes: `RenameSnapshot`, `NameCopy`, `CellEdit`, `SalesOrderRenameEdit` (Task 1); `loadBalances` from `@/lib/inventory/service`; `getSheetsClient`, `getDatabaseSpreadsheetId` from `@/lib/googleSheets`; `readSalesOrderListSnapshot`, `writeSalesOrderCommand` from `@/lib/salesOrders/repository`; `payloadHash` from `@/lib/salesOrders/crypto-hash`; `isMissingSheetError` from `@/lib/sheets.utils`.
- Produces:
  - `readRenameSnapshot(): Promise<{ snapshot: RenameSnapshot; loadedSalesOrders: SalesOrder[]; loadedSalesOrderItems: SalesOrderItem[] }>`
  - `applyCellEdits(edits: readonly CellEdit[]): Promise<void>` (copy the implementation approach from `productReplacement/sheets.ts`, but write names as text: do not use its number-coercing `cellValue`)
  - `applySalesOrderRename(edit: SalesOrderRenameEdit, loaded, actor: string, nowIso: string, renameId: string): Promise<CellEdit[]>`
  - `ensureRenameAuditTabs()`, `appendRenameAuditStart(renameId, actor, startedAt, productCount)`, `appendRenameAuditRows(renameId, edits, appliedAt)`, `finishRenameAudit(renameId, status: "completed"|"partial", finishedAt, error?)` on tabs `ProductRenames` (RenameId, Actor, StartedAt, FinishedAt, Status, ProductCount, Error) and `ProductRenameRows` (RenameId, Sheet, RowNumber, Column, OldValue, NewValue, AppliedAt).

- [ ] **Step 1: Read `src/lib/productReplacement/sheets.ts` end to end** and reuse its structure (batchGet with per-tab fallback on `isMissingSheetError`, audit-tab creation).
- [ ] **Step 2: Implement `readRenameSnapshot`.** Read the **raw** `Products!A2:K` rows (not `getProductsOnly`, which filters rows and would shift row numbers); `rowNumber = index + 2`. On-hand per product = sum of `onHand` across all warehouses from `loadBalances().balances`. Name-copy sources (verified columns; confirm each against its reader before relying on it):
  - `PurchaseRequestItems!A2:X`: productId idx 3, code idx 4, **name idx 5 (column F)**; document = `prId` idx 1.
  - `DeliveryReceiptItems!A2:L`: drNumber idx 0, productId idx 2, code idx 3, **description idx 4 (column E)**, status idx 7 (skip `"deleted"`).
  - `QuotationDetails!A2:M`: quotationNo idx 0, productId idx 1, code idx 2, **description idx 3 (column D)**.
  - `PurchaseOrderItems!A2:I`: poNumber idx 0, productId idx 3, **description idx 4 (column E)**.
  - Sales Orders via `readSalesOrderListSnapshot()`: per item `productNameSnapshot` and `description` become two copies (`ProductNameSnapshot`, `Description`); `salesOrderVersions[orderId] = order.version`.
  - Proformas via `readProformas()` from `@/lib/proforma/repository`: one copy per `items[]` line (`salesOrderItemId`, `productName`); resolve the product through the matching Sales Order item.
  Missing tabs read as empty.
- [ ] **Step 3: Implement `applySalesOrderRename`** following `applySalesOrderEdit` in the replacement sheets: build updated items (only the listed fields changed), one `history` event per item with `eventType: "PRODUCT_RENAMED"` (check `SalesOrderHistory.eventType` type in `src/types/salesOrder.ts`; widen the union if it is closed), and `writeSalesOrderCommand({ commandType: "so.update", expectedVersion, ... })`. Return the audit `CellEdit[]` (sheet `SalesOrderItems`, column `ProductNameSnapshot:<itemId>` / `Description:<itemId>`).
- [ ] **Step 3b: Sales Order Tracker re-sync.** `resyncSalesOrderTracker(salesOrderId: string): Promise<void>`: re-read the order and its items (the reader used by `src/app/api/sales-orders/[id]/route.ts`) and call `syncSalesOrderToTracker(order, items)` from `@/lib/salesOrders/trackerWriter`. Called once per successfully renamed order.
- [ ] **Step 3c: Proforma rename.** In `src/lib/proforma/service.ts` add and export `renameProformaItems(edit: ProformaRenameEdit): Promise<CellEdit[]>` (audit rows: sheet `ProformaInvoices`, column `items:<salesOrderItemId>`). It runs inside `withProformaLock`, re-reads the invoice, copies it, changes only lines whose `productName` still equals `oldName`, and saves through the existing `saveMirrored(invoice, previous)` so the source tracker's joined-name column is updated with the same guards as a normal save. `version` stays unchanged. If the source tracker was edited by hand and the guard throws, that invoice is reported as a failure and nothing is overwritten.
- [ ] **Step 4: Implement the audit helpers** modelled on the replacement ones.
- [ ] **Step 5: Verify** `npx tsc --noEmit -p .` passes (no test hits live Sheets). Commit `feat(products): bulk rename sheets I/O`.

### Task 3: Service and API routes

**Files:**
- Create: `src/lib/productRename/service.ts`, `src/app/api/products/rename-preview/route.ts`, `src/app/api/products/rename/route.ts`

**Interfaces:**
- Consumes: Task 1 and Task 2 exports; `requireAdminSession`; `invalidateUsageCache` from `@/lib/productReplacement/service`.
- Produces:
  - `previewRename(rows: RenameRequestRow[]): Promise<RenamePlan>`: reads the snapshot, returns `planRename` (no writes).
  - `applyRename(rows: RenameRequestRow[], actor: string): Promise<RenameResult>` with `RenameResult { renameId: string; status: "completed"|"partial"; renamed: number; rows: RenameRowResult[]; failures: string[] }` (add to `types.ts`).
  - `POST /api/products/rename-preview` body `{ text: string; confirmStock?: string[] }` (codes confirmed); `POST /api/products/rename` same body. Both parse with `parseRenameInput`, set `confirmStock` for listed codes (case-insensitive), return JSON. Non-admin gets the `Response` from `requireAdminSession`. Empty/over 500 rows returns 400.

- [ ] **Step 1: Read the Next.js route docs** in `node_modules/next/dist/docs/` and copy the style of `src/app/api/products/[id]/replace/route.ts`.
- [ ] **Step 2: Implement `applyRename`.** Re-read the snapshot and re-plan at apply time (never trust a client preview). Order: `ensureRenameAuditTabs`, `appendRenameAuditStart`, then for each `ok` row in turn: apply that product's non-SO `cellEdits` (Products row first), `appendRenameAuditRows`, then its Sales Order edits one order at a time (after each success call `resyncSalesOrderTracker`; a tracker failure goes to `failures` with the order number), then its proforma edits one invoice at a time via `renameProformaItems`; catch per order and per invoice, push to `failures`, continue. Plan SO and proforma edits per row (not globally) so one product's failure does not skip others. `finally`: `invalidateUsageCache()`, `finishRenameAudit(..., failures.length ? "partial" : "completed", ...)`.
- [ ] **Step 3: Verify** `npx tsc --noEmit -p .` and `npm run test:product-rename`. Commit `feat(products): bulk rename service and routes`.

### Task 4: Admin dialog on the Products page

**Files:**
- Create: `src/lib/services/product-rename.service.ts`, `src/components/product-rename-dialog.tsx`
- Modify: `src/app/dashboard/products/page.tsx` (render the dialog and an admin-only "Bulk rename" button using the existing `isAdmin` at line ~258)

**Interfaces:**
- Consumes: the two routes (Task 3); UI primitives as used in `src/components/product-replacement-dialog.tsx` (`Dialog`, `Button`, `toast`).
- Produces: `ProductRenameDialog({ open, onClose, onDone })`.

- [ ] **Step 1: Implement the client service** `productRenameService.preview(text, confirmStock)` and `.apply(text, confirmStock)` (axios, same style as `product-replacement.service.ts`).
- [ ] **Step 2: Implement the dialog.** Steps: textarea ("code, new name" per line; tabs from Excel work) then **Preview** then a table per row (code, old name, new name, status badge, reason) with an expandable list of changes grouped by document type (reuse the labels approach from the replacement dialog) and a "kept (custom text)" count. Rows with status `needs_stock_confirm` show a checkbox; ticking it adds the code to `confirmStock` and re-previews. **Apply** is disabled while any row is blocked-only/empty; blocked rows are skipped and said so ("N blocked rows will be skipped"). After apply show renamed count, failures, and status; call `onDone()` to reload products.
- [ ] **Step 3: Wire into `products/page.tsx`**, visible only when `isAdmin`.
- [ ] **Step 4: Verify** `npx tsc --noEmit -p .` and `npm run lint` on the touched files. Commit `feat(products): bulk rename dialog`.

### Task 5: End-to-end check

- [ ] **Step 1: Run** `npm run test:product-rename && npm run test:product-replacement && npx tsc --noEmit -p .`. Expected: all pass.
- [ ] **Step 2: Manual run against real data (preview only first).** Start the app (`npm run dev`), sign in as admin, paste two real zero-stock products, confirm the preview lists the expected DR/PR/quotation/PO/SO lines and that a deliberately custom description appears under "kept". Apply one product, then open one of its DRs and one SO and confirm the new name; check the `ProductRenames` and `ProductRenameRows` tabs; re-paste the same list and confirm every row now shows no-op.
- [ ] **Step 3: Final sweep (guard, not discovery):** `grep -rln "productNameSnapshot\|ProductNameSnapshot\|productName\|description" src/lib` and confirm every file that persists (not just displays) a product name is covered by Global Constraints. In the manual run, also confirm the Sales Order Tracker row and a proforma's source-tracker name cell show the new name for a renamed product that has an SO and a proforma. Anything else found gets a fixture row in Task 1 and a reader in Task 2 before shipping.
- [ ] **Step 4: Refresh** the KOS handoff `C:\Users\chris\KOS\02 - Projects\Active\AIC\handoff.md` (replace, don't append) per AGENTS.md.

## Self-review notes

- Spec coverage: input, preview classes, per-row apply, audit, admin-only, kept-custom-text, idempotent re-run, blocked merge names, stock confirm: all mapped (Tasks 1-4). Non-goals untouched. Reversal tool is out of scope; the audit rows hold old values for it.
- Name copies were enumerated from code (see Global Constraints), including proforma invoices and both trackers. Task 5 step 3 re-runs the sweep as a final guard, not as discovery.
- Closed/cancelled Sales Orders are renamed too: the repository writer has no status guard (only the service does). Version conflicts are reported as failures, never skipped silently (Task 3).
