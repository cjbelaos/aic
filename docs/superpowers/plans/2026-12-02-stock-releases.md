# Stock Releases Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record items handed to technicians (no price, not on any client document), deduct them from stock, and report who got what for which job.

**Architecture:** A new `StockReleases` header tab; each released product is one negative `StockMovements` row (type and sourceType `RELEASE`), so existing balance math and history pick it up. Rules live in pure modules; a new release service writes inside the existing inventory lock; one new dashboard page lists, creates, cancels, totals, exports and prints.

**Tech Stack:** Next.js 16 (repo-specific; read `node_modules/next/dist/docs/` first), TypeScript, Google Sheets, exceljs, existing `EntityTable` / `SearchableSelect` / `DatePickerInput`.

**Spec:** `docs/superpowers/specs/2026-12-02-stock-releases-design.md`

## Global Constraints

- Work on branch `feat/stock-releases`. Commit the spec and this plan first. Do not push or merge without Chris.
- Never run tests against live Google. Service tests mock every `@/lib/*` I/O module.
- `releaseReport.ts` and `releaseSlip.ts` are pure: relative `.ts` imports only (no `@/` aliases, as `domain.ts` requires) and no UI libraries such as `sonner`.
- `npm run setup:inventory -- --apply` changes the live sheet: **ask Chris at that moment**.
- No prices, costs, returns, drafts, approvals, serial numbers or free-text items.
- Never call `resolveDocumentStatus` for releases: `blocked` refuses, `needs_approval` only warns and saves.
- Purposes, verbatim: `PMS`, `Repair`, `Installation/Project`, `Technician restock`, `In-house maintenance`, `Other` (note required for `Other`).
- Status values: `released`, `cancelled`. Release number: `REL-{yyyy}-{0001}`.
- `StockReleases` header row: `ReleaseId | ReleaseNo | Date | WarehouseId | TechnicianUserId | TechnicianName | Purpose | CompanyId | DrNumber | Note | Status | CreatedBy | CreatedAt | UpdatedBy | UpdatedAt` (A:O).
- Create and cancel need access level operate or manage; anyone signed in can view, export, print.
- No future dates ("today" is Asia/Manila).
- Releases never write to DRs, Service Invoices, Purchase Requests or Contract Releases.

## Review Focus

- One short line among many: nothing at all is written, and the message names **every** short product (Task 3 test).
- Same product entered on two rows (12 + 12 with 20 on hand): refused as 24 (Task 3 test).
- Movement write fails after the header: header ends `cancelled`, original error returned; if cleanup also fails the release shows as Incomplete and can be cancelled (Tasks 2 and 3 tests).
- A date typed just after midnight in Manila is not rejected as "future" (Task 1 test on `manilaToday`).
- Double-clicking Save must not create two releases: Save is disabled while the request runs (Task 5 manual check).

---

### Task 1: Release rules in the inventory domain

**Files:**
- Modify: `src/lib/inventory/domain.ts`, `src/lib/inventory/sheets.ts` (`rowToMovement`), `src/lib/inventory/export.ts`, `src/app/dashboard/inventory/page.tsx` (`TYPE_LABEL`)
- Create: `scripts/inventory-tests/release-test.ts`
- Modify: `scripts/inventory-tests/run.ts` (import it)

**Interfaces (produces, all exported from `domain.ts`):**
```ts
type MovementType = /* existing */ | "RELEASE";
type MovementSourceType = "ENTRY" | "TRANSFER" | "RELEASE";   // StockMovement.sourceType; HistoryRow.source.kind adds "RELEASE"
type InventoryAction = /* existing */ | "release:create" | "release:cancel";  // both in OPERATE_ACTIONS
const RELEASE_PURPOSES: readonly string[];
interface ReleaseItem { productId: string; qty: number }
interface ReleaseInput { date: string; warehouseId: string; technicianUserId: string; purpose: string; companyId: string; drNumber: number | null; note: string; items: ReleaseItem[] }
interface StockRelease { releaseId: string; releaseNo: string; date: string; warehouseId: string; technicianUserId: string; technicianName: string; purpose: string; companyId: string; drNumber: number | null; note: string; status: "released" | "cancelled"; createdBy: string; createdAt: string }
interface ReleaseDr { drNumber: number; date: string; companyId: string; forCompanyId: string; status: string }
function parseSourceType(raw: string): MovementSourceType;            // unknown -> "ENTRY"
function manilaToday(now?: Date): string;                              // yyyy-MM-dd in Asia/Manila
function validateReleaseInput(input: ReleaseInput, trackedProductIds: ReadonlySet<string>, today: string, label?: (id: string) => string): string | null;
function mergeReleaseItems(items: ReleaseItem[]): ReleaseItem[];       // one per product, first-seen order
function nextReleaseNo(existing: string[], date: string): string;
function isOfferableDr(status: string): boolean;                       // false for cancelled, deleted, void (any case)
function resolveReleaseDr(drNumber: number | null, companyId: string, drs: readonly ReleaseDr[]): { companyId: string } | { error: string };
function releaseMovements(release: Pick<StockRelease, "releaseId" | "releaseNo" | "date" | "warehouseId" | "note"> & { items: ReleaseItem[] }, actor: string, now: string): Omit<StockMovement, "movementId">[];
```

- [ ] **Step 1: Write `release-test.ts`**

```ts
const tracked = new Set(["P1", "P2"]);
const ok = { date: "2026-12-02", warehouseId: "W1", technicianUserId: "U1", purpose: "PMS", companyId: "", drNumber: null, note: "", items: [{ productId: "P1", qty: 5 }] };
const check = (patch: object) => validateReleaseInput({ ...ok, ...patch }, tracked, "2026-12-02");
assert.equal(check({}), null);
assert.match(check({ date: "2026-12-03" })!, /future/i);
assert.match(check({ date: "nope" })!, /date/i);
assert.match(check({ warehouseId: "" })!, /warehouse/i);
assert.match(check({ technicianUserId: "" })!, /technician/i);
assert.match(check({ purpose: "Gift" })!, /purpose/i);
assert.match(check({ purpose: "Other" })!, /note/i);
assert.equal(check({ purpose: "Other", note: "loan" }), null);
assert.match(check({ items: [] })!, /at least one/i);
assert.match(check({ items: [{ productId: "P9", qty: 1 }] })!, /track/i);
for (const qty of [0, -1, NaN]) assert.match(check({ items: [{ productId: "P1", qty }] })!, /greater than 0/i);

assert.equal(manilaToday(new Date("2026-12-01T16:00:00Z")), "2026-12-02");
assert.deepEqual(mergeReleaseItems([{ productId: "P1", qty: 12 }, { productId: "P2", qty: 1 }, { productId: "P1", qty: 12 }]), [{ productId: "P1", qty: 24 }, { productId: "P2", qty: 1 }]);
assert.equal(nextReleaseNo([], "2026-12-02"), "REL-2026-0001");
assert.equal(nextReleaseNo(["REL-2026-0007", "REL-2025-0099"], "2026-12-02"), "REL-2026-0008");
assert.equal(parseSourceType("release"), "RELEASE");
assert.equal(parseSourceType("TRANSFER"), "TRANSFER");
assert.equal(parseSourceType(""), "ENTRY");

const drs = [{ drNumber: 4121, date: "2026-12-02", companyId: "C1", forCompanyId: "", status: "printed" },
  { drNumber: 7, date: "2026-12-02", companyId: "BILL", forCompanyId: "C2", status: "created" },
  { drNumber: 8, date: "2026-12-02", companyId: "C1", forCompanyId: "", status: "Cancelled" }];
assert.deepEqual(resolveReleaseDr(null, "", drs), { companyId: "" });
assert.deepEqual(resolveReleaseDr(4121, "", drs), { companyId: "C1" });
assert.deepEqual(resolveReleaseDr(7, "", drs), { companyId: "C2" });
assert.deepEqual(resolveReleaseDr(7, "BILL", drs), { companyId: "BILL" });
for (const bad of [resolveReleaseDr(4121, "C2", drs), resolveReleaseDr(8, "", drs), resolveReleaseDr(999, "", drs)]) assert.ok("error" in bad);

assert.equal(canPerform("operate", "release:create"), true);
assert.equal(canPerform("operate", "release:cancel"), true);
assert.equal(canPerform("view", "release:create"), false);

const rows = releaseMovements({ releaseId: "RLS-000001", releaseNo: "REL-2026-0001", date: "2026-12-02", warehouseId: "W1", note: "", items: [{ productId: "P1", qty: 5 }] }, "U1", "now");
assert.equal(rows[0].qty, -5);
assert.equal(rows[0].type, "RELEASE");
assert.equal(rows[0].sourceType, "RELEASE");
assert.equal(rows[0].sourceId, "RLS-000001");
assert.equal(rows[0].referenceNo, "REL-2026-0001");

const opening = { movementId: "MOV-1", date: "2026-12-01", warehouseId: "W1", productId: "P1", qty: 20, type: "OPENING" as const, sourceType: "ENTRY" as const, sourceId: "", referenceNo: "", note: "", status: "active" as const, createdBy: "U1", createdAt: "" };
const out = { ...rows[0], movementId: "MOV-2" };
const balance = (ms: StockMovement[]) => computeBalances({ movements: ms, drLines: [], safety: [], trackedProductIds: tracked }).get(stockKey("W1", "P1"))!;
assert.equal(balance([opening, out]).onHand, 15);
assert.equal(balance([opening, { ...out, status: "void" }]).onHand, 20);
assert.equal(balance([opening, { ...out, date: "2026-11-30" }]).onHand, 20);
assert.match(validateVoid(out, new Map())!, /cancel the release/i);
assert.deepEqual(buildHistoryRows({ movements: [out], drLines: [], transferNos: new Map() })[0].source, { kind: "RELEASE", id: "RLS-000001", label: "REL-2026-0001" });
```

- [ ] **Step 2:** `npm run test:inventory` → FAIL (missing exports).
- [ ] **Step 3:** Implement the interfaces. `rowToMovement` uses `parseSourceType` (today it maps anything unknown to `ENTRY`, which would let a release line be voided alone). Add `RELEASE: "Release"` to both `TYPE_LABEL` maps.
- [ ] **Step 4:** `npm run test:inventory` and `npx tsc --noEmit` → PASS.
- [ ] **Step 5:** Commit `feat(inventory): stock release rules and movement type`.

### Task 2: Release views, filters, totals, export rows and slip (pure)

**Files:**
- Create: `src/lib/inventory/releaseReport.ts`, `src/lib/inventory/releaseSlip.ts`, `scripts/inventory-tests/release-report-test.ts`
- Modify: `scripts/inventory-tests/tsconfig.json` (include both), `scripts/inventory-tests/run.ts`

**Interfaces:**
- Consumes: `StockRelease`, `StockMovement`, `ReleaseItem` from `./domain.ts`.
- Produces:
```ts
interface ReleaseView extends StockRelease { items: ReleaseItem[]; incomplete: boolean }
interface ReleaseFilters { from: string; to: string; technicianUserId: string; purpose: string; companyId: string; warehouseId: string; productQuery: string; showCancelled: boolean }  // "" = any
interface FilteredRelease { release: ReleaseView; matchedItems: ReleaseItem[] }
type ProductInfo = { code: string; name: string; unit: string };
interface ReleaseNames { warehouse(id: string): string; company(id: string): string; product(id: string): ProductInfo }
function toReleaseViews(releases: StockRelease[], movements: StockMovement[]): ReleaseView[];   // newest date then releaseNo first
function filterReleases(views: ReleaseView[], filters: ReleaseFilters, product: (id: string) => ProductInfo): FilteredRelease[];
function releaseTotals(rows: FilteredRelease[]): ReleaseItem[];                                  // excludes cancelled; rounded to 4 dp
function releaseExportRows(rows: FilteredRelease[], names: ReleaseNames): { releases: (string | number)[][]; totals: (string | number)[][] };  // header row first
function releaseSlipHtml(release: ReleaseView, names: ReleaseNames & { warehouseAddress(id: string): string[]; user(id: string): string }): string;
```
`toReleaseViews`: items are `-qty` of the release's `RELEASE` movements (active ones when `released`, all when `cancelled`); `incomplete` = `released` with no active movement. Releases columns: `Date, Release No., Technician, Purpose, Customer, DR, Warehouse, Status, Product Code, Product, Qty, Unit, Note`. Totals columns: `Product Code, Product, Qty, Unit`.

- [ ] **Step 1: Write tests** over three releases (R1 released: P1×5, P2×1; R2 released: P1×3; R3 cancelled: P1×9):
  - R1 view items `[{P1,5},{P2,1}]`; a `released` header with no movements has `incomplete === true`; R3 is not incomplete and lists P1×9.
  - Default filters hide R3; `showCancelled: true` shows it; totals are `P1 8, P2 1` either way.
  - `productQuery` matching P2's name (case-insensitive) or code returns only R1 with `matchedItems` = P2 only; `release.items` still has both.
  - `from`/`to` inclusive; technician, purpose, company, warehouse each narrow.
  - `releaseExportRows`: one row per matched item; cancelled rows listed when shown but absent from totals.
  - `releaseSlipHtml`: contains `INTERNAL STOCK RELEASE`, release no., technician, `Released by`, `Received by`, `DR` number when set; a product name `ELBOW 1" <x>` appears HTML-escaped; does not match `/price|amount|₱/i`.
- [ ] **Step 2:** `npm run test:inventory` → FAIL.
- [ ] **Step 3:** Implement. Slip markup and CSS follow `printSlip` in `src/app/dashboard/stock-transfers/page.tsx` (A4, auto-print script); columns Qty, Unit, Item; signature lines "Released by: <creator name>" (`names.user(release.createdBy)`; it is a user id) and "Received by: <technician>".
- [ ] **Step 4:** `npm run test:inventory` → PASS.
- [ ] **Step 5:** Commit `feat(inventory): stock release report and slip`.

### Task 3: Sheets layer and release service

**Files:**
- Create: `src/lib/inventory/releaseSheets.ts`, `src/lib/inventory/releaseService.ts`, `scripts/test-stock-releases.cjs`
- Modify: `src/lib/inventory/sheets.ts` (export `client`, `readRows`, `guardWrite`; add `StockReleases` to `INVENTORY_SHEET_HEADERS`), `src/lib/inventory/service.ts` (export `labels`, `requireAction`), `scripts/setup-inventory-sheets.mjs` (`NEW_TABS.StockReleases`), `package.json` (append `&& node scripts/test-stock-releases.cjs` to `test:inventory`)

**Interfaces:**
- Consumes: Task 1 functions; `toReleaseViews`, `ReleaseView` (Task 2); `appendMovements`, `listMovements`, `setMovementStatus`; `loadBalances`, `labels`, `requireAction`, error classes from `service.ts`; `withInventoryLock`; `getUsers`, `getCompanies`, `getDeliveryReceipts`.
- Produces:
```ts
// releaseSheets.ts
const RELEASES_SHEET = "StockReleases";
function listReleases(): Promise<StockRelease[]>;                       // blank DrNumber -> null
function appendRelease(input: Omit<StockRelease, "releaseId" | "releaseNo">, actor: string): Promise<StockRelease>;  // ids "RLS-000001" via nextStableId, releaseNo via nextReleaseNo
function setReleaseStatus(releaseId: string, status: StockRelease["status"], actor: string): Promise<void>;        // writes K and N:O only
// releaseService.ts
function listReleaseDrs(): Promise<ReleaseDr[]>;                        // drNumber > 0
function createRelease(input: ReleaseInput, actor: { userId: string; level: AccessLevel }): Promise<{ release: ReleaseView; check: StockCheck }>;
function cancelRelease(releaseId: string, actor: { userId: string; level: AccessLevel }): Promise<ReleaseView>;
```

- [ ] **Step 1: Write `scripts/test-stock-releases.cjs`.** Load `releaseService.ts` with `load` from `./test-fti-recalculation.cjs`. Mock `@/lib/inventory/domain` and `releaseReport` with the compiled output under `tmp/inventory-tests/out/src/lib/inventory/`; mock sheets, service helpers, user/company/delivery sheets with in-memory arrays (P1 opening 20 at W1 dated 2026-12-01, safety 5, P2 tracked with no opening); mock `withInventoryLock` as a promise-chain mutex. The `@/lib/inventory/service` mock must not stub the rules under test: its `requireAction` uses the real compiled `canPerform` (throwing an error with status 403), and its `loadBalances` runs the real compiled `computeBalances` over the same in-memory movements that the `appendMovements` and `setMovementStatus` mocks write. Assert:
  - view level: `createRelease` and `cancelRelease` reject with status 403, nothing written.
  - 5 of P1 → on hand 15, header `released`, `technicianName` taken from the user list; cancel → 20, header `cancelled`; second cancel rejects.
  - 21 → rejects 409, no header and no movement; `P1 12 + P1 12` → rejects 409 naming 24.
  - P1 25 plus P2 1 → rejects, message contains both product names.
  - 18 → resolves, `check.result === "needs_approval"`, header `released`, on hand 2.
  - P2 → rejects; P1 dated 2026-11-30 → resolves, `check.skipped.length === 1`, on hand unchanged.
  - Unknown technician, inactive warehouse, unknown customer, cancelled DR → 422, nothing written. DR 4121 with blank customer stores its company.
  - Two concurrent 15s → exactly one rejects.
  - `appendMovements` throws → rejects with that error, header `cancelled`. With `setReleaseStatus` also throwing → same original error, header stays `released`, `toReleaseViews` marks it incomplete, and `cancelRelease` later succeeds.
  - Cancel order: when `setReleaseStatus` throws during cancel, movements are already void.
- [ ] **Step 2:** `npm run test:inventory` → FAIL.
- [ ] **Step 3: Implement.** `createRelease`: `requireAction("release:create")`; then inside `withInventoryLock`: `validateReleaseInput` (today = `manilaToday()`), check active warehouse, technician, customer, `resolveReleaseDr`; merge items; `checkDrParts(balances, warehouseId, lines, tracked, date)`; if `blocked`, throw `InventoryBlockedError` listing every blocked line as `Not enough stock at {warehouse}: {product} needs {n}, {m} on hand`; **write header, then movements, never the reverse**; on movement failure try (void any rows with that sourceId, set header `cancelled`), swallow cleanup errors, rethrow the original. `cancelRelease`: requires `released`; **void movements first, then set the header**.
- [ ] **Step 4:** `npm run test:inventory`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5:** Commit `feat(inventory): stock release sheets and service`.

### Task 4: API routes

**Files:**
- Create: `src/app/api/inventory/releases/route.ts`, `src/app/api/inventory/releases/[releaseId]/cancel/route.ts`

**Interfaces:**
- Consumes: `inventoryRoute`; Task 3 service and `listReleases`.
- Produces:
  - `GET /api/inventory/releases` → `{ level, releases: ReleaseView[], products: { productId, productCode, productName, unit }[] (all products, for old releases), trackedProductIds: string[] (active tracked, for the form), technicians: { userId, fullName }[], companies: { companyId, companyName, customer: boolean }[], drs: ReleaseDr[] (isOfferableDr only) }`. `unit` is the product unit's `unitCode`. Never return other user fields.
  - `POST /api/inventory/releases` body `ReleaseInput` → 201 `{ release, check }`.
  - `POST /api/inventory/releases/{releaseId}/cancel` → `ReleaseView`.

- [ ] **Step 1:** Write both routes, coercing body fields as `src/app/api/inventory/transfers/route.ts` does (blank `drNumber` → `null`). Copy the dynamic-params signature from `transfers/[id]/cancel/route.ts`.
- [ ] **Step 2:** `npx tsc --noEmit` and `npx eslint src/app/api/inventory/releases` → clean.
- [ ] **Step 3:** Commit `feat(inventory): stock release routes`.

### Task 5: Stock Releases page, form, slip, export

**Files:**
- Create: `src/app/dashboard/stock-releases/page.tsx` (list, filters, totals, detail, cancel), `src/components/inventory/release-form.tsx`, `src/lib/inventory/releaseExport.ts`
- Modify: `src/components/app-sidebar.tsx` (Inventory section, after Stock Transfers: `Stock Releases`, `/dashboard/stock-releases`, icon `PackageMinus`), `src/components/inventory/dr-stock.tsx`

**Interfaces:**
- Consumes: Task 4 responses; `filterReleases`, `releaseTotals`, `releaseExportRows`, `releaseSlipHtml`; `useActiveWarehouses`, `useStockCheck` (pass `date`), `StockLineHint`, `SkippedStockNotice`.
- Produces: `StockLineHint` gains `safetyMode?: "approval" | "warn"` (default `"approval"`; `"warn"` reads `uses {n} of {m} safety stock`). `SkippedStockNotice` gains `documentLabel?: string` (default `"DR"`). `exportStockReleases(rows: FilteredRelease[], names: ReleaseNames): Promise<void>` writes sheets `Releases` and `Item totals`, following `src/lib/inventory/export.ts`.

- [ ] **Step 1:** Add the two props; DR and transfer screens keep their current wording.
- [ ] **Step 2:** Build the page as `stock-transfers/page.tsx` is built (`EntityTable` with `mobileLayout`). Filters: date range, technician, purpose, customer, warehouse, item search, show cancelled. Columns: Date, Release no., Technician, Purpose, Customer, DR, Warehouse, Items (`{lines} lines · {sum} pcs` of matched items), Status (`Released`, `Cancelled`, `Incomplete, cancel and re-enter`). Totals table under the list. Row click opens the full lines with Print and Cancel. Cancel confirms with `Cancel {releaseNo}? The stock goes back to {warehouse}.` Create and cancel buttons only when `canPerform`.
- [ ] **Step 3:** Build the form: warehouse, date (default `manilaToday()`), technician, purpose, customer (optional, companies with `customer`), DR (optional; narrowed to `companyId`/`forCompanyId` of the chosen customer; picking one fills a blank customer with `forCompanyId || companyId`; changing customer clears a DR that no longer matches), note. Item rows: searchable product select with the **full product name visible** after selection, quantity (decimals allowed), remove; "Add item" focuses the new row. Show hints with `safetyMode="warn"` and the skipped notice with `documentLabel="release"`. On safety use, save without a confirm and toast the warning. On a blocked error show the server message plus `Enter or correct the count in Stock on Hand.` Save is disabled while saving; a failed save keeps all typed rows. Dialog ignores outside clicks.
- [ ] **Step 4:** Wire Print (`window.open` + `releaseSlipHtml`, pop-up toast as transfers) and Export Excel (filtered result).
- [ ] **Step 5:** `npm run test:inventory`, `npm run test:delivery-releases`, `npm run test:contract-releases` (the Contract Release sheet uses `dr-stock.tsx`), `npx tsc --noEmit`, `npx eslint` on touched files, `npm run build` → pass.
- [ ] **Step 6:** Commit `feat(inventory): stock releases page`.

### Task 6: Live setup, walk-through, notes

**Files:**
- Modify: `docs/superpowers/specs/2026-12-02-stock-releases-design.md` (status), `C:\Users\chris\KOS\02 - Projects\Active\AIC\handoff.md`

- [ ] **Step 1:** `npm run setup:inventory` (report only) → `StockReleases` listed as the only missing tab. **Ask Chris**, then run with `-- --apply`.
- [ ] **Step 2:** Walk-through with Chris on desktop and a ~390px screen: create, double-click Save yields one release, hint and shortfall text, history shows "Release REL-…" with no void button, print preview is one A4 page for 16 lines, export totals match, cancel restores stock. The ACE Bohol release is real data: Chris enters or approves it; do not create test releases in the live sheet. Before entering it: `90 ELBOW PLAIN 1/2"` has an AZI opening count of 20 **dated 2026-12-02** (the other 15 are dated 2026-12-01), so a release dated 2026-12-01 would not deduct that line. Date it 2026-12-02 or later. Chris confirmed (2026-12-02) the 20 is the quantity **before** the 4 were handed out, so 16 should remain.
- [ ] **Step 3:** Update the handoff: feature state, and for the paused Supabase migration (`migration/codex-modules`): needs a `stock_releases` table with RLS and audit trigger, import mapping, PostgreSQL branches in `releaseSheets.ts`, `parseSourceType` in the migrated `rowToMovement`; expect conflicts in `domain.ts`, `sheets.ts`, `service.ts`.
- [ ] **Step 4:** Commit `docs: stock releases status`.
