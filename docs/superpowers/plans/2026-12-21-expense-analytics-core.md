# Expense Analytics, Plan A: Report Model and In-App Pages

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Managers and executives open Reports → Expense Analytics, see an Executive Summary and drill into Detailed Analytics, all computed by one server-side report model.

**Architecture:** Pure functions under `src/lib/expenseAnalytics/` turn liquidations, receipts, FTI requests, miscellaneous master data and users into a `ReportModel`. One GET route loads data through the existing readers, enforces scope before aggregating, and returns the model. Two client views render it. Exports (Plan B) and shared links (Plan C) reuse the same `buildReport`.

**Tech Stack:** Next.js 16, React, TypeScript, recharts (installed), Node `assert` scripts using the `load()` transpile harness from `scripts/test-liquidation-returns.cjs`.

**Spec:** `docs/superpowers/specs/2026-12-21-expense-analytics-design.md`

**Scope split:** This plan covers spec sections Report experience, Calculation contract, Insights and audit, and the in-app part of Access. **Plan B** (Excel, PDF, Print) and **Plan C** (shared links, snapshots, Shared Reports page, public routes, acceptance check 4) are separate follow-ups and must not be started here. The Shared Reports sidebar entry belongs to Plan C.

## Global Constraints

- Read the relevant guide in `node_modules/next/dist/docs/` before writing any route or page code (this is not the Next.js you know).
- Sum each receipt item once in integer centavos. Never add parent totals to receipts. Never subtract returns from receipt spend.
- Use inclusive Manila calendar dates (`Asia/Manila`). Currency is PHP.
- Enforce scope before aggregating. Deny unknown positions by default. Use the server session and an explicit `isSuperAdmin` check.
- Read data only through the existing readers: `getAllLiquidations`, `getAllReceiptItems`, `getAllFTIRequests`, `getAllMiscellaneous`, `getUsers`, `getDepartments`, `getPositions`. Never read Sheets directly.
- `ReceiptItem.category` holds the Miscellaneous **code**. Fuel/toll matching must mirror `liquidation-print-document.tsx` lines 107-124 (`fuel`/`fuel`/`gasoline`; `rfid`/`toll`). Do not edit the print document: UI changes must not alter printed output.
- Reuse `getLiquidationReturnAmount`, `getLiquidationReturnStatus` and `returnAmountUnavailable` from `src/lib/liquidation-returns.ts`. Do not reimplement them.
- Local dev uses the **live** spreadsheet. Make no writes and add no test data. This feature is read-only.
- Compact desktop UI (11px body, 10px min). The Detailed Analytics toolbar follows the table page standard: search on the right, three inline filters plus More, one Clear. Load the `dataviz` skill before the chart task.
- Work on a new branch `feat/expense-analytics` from `main`. Leave `AZI-Warehouse-Inventory.pdf` alone. Task 1 commits the spec and this plan.
- Proposed defaults, **to be confirmed by the user** (spec "Review before implementation"): current month, receipt date, approved, All Sources; department = owner's current department; managers see their own department, Superadmin and CEO/CFO/COO see all; budget and returns panels use approval date; SAVED drafts are excluded everywhere; pending = SUBMITTED and REQUESTED_FOR_CHANGE; rejected = REJECTED.

## Review Focus

1. Blank, string or `"1,200.50"` amounts from Sheets: parsed to centavos, blank = 0, garbage excluded and counted, never `NaN` (Task 1).
2. Several approved liquidations on one control number: compared once against the single FTI request, flagged ambiguous when they cannot be matched, never double-counted (Task 4).
3. Owner deactivated, deleted or in no department: excluded from scoped results, counted only for a Superadmin (Task 3).
4. Receipt dated outside the period on a liquidation approved inside it: counted on approval basis, not on receipt basis (Task 3).
5. Float drift such as `0.1 + 0.2`: totals exact in centavos (Task 1).

---

### Task 1: Branch, harness, money and classification

**Files:**
- Create: `src/lib/expenseAnalytics/money.ts`, `src/lib/expenseAnalytics/classify.ts`, `scripts/test-expense-analytics.cjs`
- Modify: `package.json` (add `"test:expense-analytics": "node scripts/test-expense-analytics.cjs"`)

**Interfaces:**
- Produces: `toCentavos(value: unknown): number | null`; `formatPeso(centavos: number): string`; `type Bucket = "GAS" | "TOLL" | "MISC"`; `classifyReceipt(code: string, misc: ReadonlyMap<string, string>): { bucket: Bucket; miscCode: string; unclassified: boolean }`. `misc` maps code → description.

- [ ] **Step 1:** `git switch -c feat/expense-analytics`; commit the spec and this plan (`docs: expense analytics spec and plan A`).
- [ ] **Step 2:** Create `scripts/test-expense-analytics.cjs` with the `load(file, mocks)` helper copied from `scripts/test-liquidation-returns.cjs` and a `main()` that runs numbered sections. Write failing assertions:
  - `toCentavos(0.1 + 0.2) === 30`; `toCentavos("1,200.50") === 120050`; `toCentavos("") === 0`; `toCentavos(undefined) === 0`; `toCentavos("abc") === null`; `toCentavos(-5) === null`.
  - `formatPeso(120050) === "₱1,200.50"`.
  - With `misc = new Map([["FUEL","Fuel"],["RFID","Toll / RFID"],["PARK","Parking"]])`: `classifyReceipt("FUEL", misc).bucket === "GAS"`; `"RFID"` → `"TOLL"`; `"PARK"` → `MISC`, `unclassified false`; `"ZZZ"` → `MISC`, `unclassified true`; a code whose description contains `gasoline` → `GAS`; description containing `toll` → `TOLL`.
- [ ] **Step 3:** Run `node scripts/test-expense-analytics.cjs`. Expected: FAIL, modules missing.
- [ ] **Step 4:** Implement both files. `toCentavos` strips commas and whitespace, rounds `Math.round(n * 100)`, returns `null` for non-finite or negative. `classifyReceipt` is the print-document matching rules verbatim (code lower-cased, description from `misc`).
- [ ] **Step 5:** Run the script. Expected: PASS. Commit (`feat(expense-analytics): money and receipt classification`).

### Task 2: Manila dates, periods and comparison windows

**Files:**
- Create: `src/lib/expenseAnalytics/periods.ts`
- Test: `scripts/test-expense-analytics.cjs`

**Interfaces:**
- Consumes: `manilaToday(now?: Date): string` from `src/lib/liquidation-returns.ts`.
- Produces: `type DateRange = { from: string; to: string }` (inclusive `YYYY-MM-DD`); `toManilaDate(value: string | undefined): string | null`; `resolvePreset(preset: "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR", today: string): DateRange`; `type ComparisonMode = "PREVIOUS_PERIOD" | "PREVIOUS_YEAR" | "CUSTOM" | "NONE"`; `comparisonRange(current: DateRange, mode: ComparisonMode, today: string, custom?: DateRange): DateRange | null`.

- [ ] **Step 1:** Write failing assertions:
  - `toManilaDate("2026-12-05")` → `"2026-12-05"`; `toManilaDate("2026-12-05 17:00:00")` → `"2026-12-06"` (approved dates are stored as UTC without zone); `toManilaDate("2026-12-05T17:00:00Z")` → `"2026-12-06"`; `toManilaDate("")` → `null`; `toManilaDate("garbage")` → `null`.
  - `resolvePreset("THIS_MONTH", "2026-12-21")` → `2026-12-01`..`2026-12-31`.
  - Previous period for `2026-12-01..2026-12-31` with `today = "2026-12-21"` (ongoing) is `2026-11-01..2026-11-21` (elapsed days matched, capped at the comparison period end). For a finished whole month `2026-11-01..2026-11-30` it is the whole previous month `2026-10-01..2026-10-31`. Pin both.
  - `PREVIOUS_YEAR` of `2026-12-01..2026-12-31` is `2025-12-01..2025-12-31`; `NONE` → `null`; `CUSTOM` returns the supplied range.
- [ ] **Step 2:** Run; expect FAIL. Implement with plain `Date.UTC` arithmetic on date strings (no local-time `Date`). Run; expect PASS. Commit.

### Task 3: Report model core: rows, scope, filters, groupings

**Files:**
- Create: `src/lib/expenseAnalytics/types.ts`, `src/lib/expenseAnalytics/model.ts`
- Test: `scripts/test-expense-analytics.cjs`

**Interfaces:**
- Consumes: `toCentavos`, `classifyReceipt`, `toManilaDate`, `DateRange`.
- Produces in `types.ts`: `ReportFilters { departmentIds: number[]; range: DateRange; basis: "RECEIPT" | "APPROVAL" | "CREATION"; source: "ALL" | "FTI" | "OTHER"; employeeIds?: string[]; categories?: string[]; search?: string }`; `ReportInput { liquidations: Liquidation[]; receipts: ReceiptItem[]; misc: Miscellaneous[]; users: { userId: string; fullName: string; departmentId: number; active: boolean }[]; ftiRequests: FTIRequest[] }`; `ReceiptRow { receiptItemId; liquidationId; ownerId; ownerName; departmentId; date; approvalDate: string | null; creationDate: string | null; status: "APPROVED" | "PENDING" | "REJECTED"; source: "FTI" | "OTHER"; controlNo: string; description; category; bucket: Bucket; unclassified: boolean; centavos: number; imageUrl: string; references: string[] }`.
- Produces in `model.ts`: `buildRows(input: ReportInput, scopeDepartmentIds: number[] | "ALL"): { rows: ReceiptRow[]; quality: DataQuality }` where `DataQuality { unresolvedOwners: number; badAmounts: number; missingBasisDates: number }`; `selectRows(rows: ReceiptRow[], f: ReportFilters): { approved: ReceiptRow[]; pending: ReceiptRow[]; rejected: ReceiptRow[]; excludedMissingDate: number }`; `groupRows(rows: ReceiptRow[], by: "EMPLOYEE" | "CATEGORY" | "MONTH" | "FTI"): GroupNode[]` with `GroupNode { key: string; label: string; centavos: number; receiptCount: number; children: GroupNode[]; receipts?: ReceiptRow[] }`; `summarize(rows: ReceiptRow[]): { totalCentavos; gasCentavos; tollCentavos; miscCentavos; receiptCount; distinctFtiCount }`.

- [ ] **Step 1:** In the test, build one fixture set `FX` reused by later tasks: users `u1` (After Sales, dept 1, active) and `u2` (dept 2); FTI request `CTRL-1` with `totalAmount: 1000`; liquidation `L1` (control `CTRL-1`, owner `u1`, APPROVED, `approvedDate: "2026-12-05 02:00:00"`, requested 1000) with receipts `FUEL` ₱800 dated `2026-11-30` and `PARK` ₱200 dated `2026-12-01`; liquidation `L2` (no control, owner `u1`, APPROVED, approved `2026-12-06 02:00:00`, requested 300) with one `PARK` receipt ₱300 dated `2026-12-02`. Assert (spec acceptance 1 and 2):
  - Range `2026-12-01..2026-12-31`, basis `RECEIPT`, source `FTI`: approved total 20000 centavos. Basis `APPROVAL`, source `FTI`: 100000.
  - Source `ALL`, basis `RECEIPT`: 50000, and `groupRows` by each of `EMPLOYEE`, `CATEGORY`, `MONTH`, `FTI` all sum to 50000 at the root. FTI grouping puts the no-control liquidation under `Other` keyed by `liquidationId`.
  - `summarize` reports `distinctFtiCount === 1`.
  - Review Focus 3: an owner missing from `users` or `active: false` yields no rows for a department-scoped call, and `quality.unresolvedOwners === 1`.
  - Review Focus 4: `L1` with basis `RECEIPT` and range `2026-11-01..2026-11-30` returns only the ₱800 receipt.
  - Unknown code `ZZZ` receipt stays in totals under `MISC` with `unclassified: true`. A SAVED liquidation contributes nothing. A REJECTED one lands in `rejected`, never in `approved`. A blank `approvedDate` on basis `APPROVAL` increments `excludedMissingDate`.
- [ ] **Step 2:** Run; expect FAIL. Implement. `buildRows` joins receipt → liquidation → owner, parses amounts through `toCentavos` (null → skip, `badAmounts++`), derives `source` from a nonempty trimmed `controlNo` (FTI even if the request cannot be resolved), collects reference strings from `siNumber`, `drNumber`, `crNumber`, `bsNumber`, `orNumber`, `refNo` when nonblank. `selectRows` filters by employee, category and case-insensitive description search too. Run; expect PASS. Commit.

### Task 4: Budget vs Actual and Cash Returns panels

**Files:**
- Create: `src/lib/expenseAnalytics/budget.ts`
- Test: `scripts/test-expense-analytics.cjs`

**Interfaces:**
- Consumes: `ReportInput`, `ReportFilters`, `ReceiptRow`, `toManilaDate`, `getLiquidationReturnAmount`, `getLiquidationReturnStatus`.
- Produces: `budgetVsActual(input: ReportInput, f: ReportFilters, scopeDepartmentIds: number[] | "ALL"): BudgetPanel`; `cashReturns(input: ReportInput, f: ReportFilters, scopeDepartmentIds: number[] | "ALL"): ReturnsPanel`. `BudgetPanel { requestedCentavos; actualCentavos; overrunCentavos; utilizationPct: number | null; lines: BudgetLine[]; excluded: { missingFti: number; zeroRequested: number }; flags: { ambiguous: string[]; incomplete: string[] } }`; `BudgetLine { key: string; kind: "FTI" | "OTHER"; requestedCentavos: number | null; actualCentavos: number; overrunCentavos: number }`; `ReturnsPanel { dueCentavos; lines: { liquidationId; ownerId; dueCentavos; state: "UNRECORDED" | "RETURNED" | "UNAVAILABLE" | "NOT_APPLICABLE" }[] }`. Both select whole liquidations by approval date inside `f.range`, honouring only employee, department and source filters.

- [ ] **Step 1:** Failing assertions on `FX`: range December, FTI source → exactly one line `CTRL-1`, requested 100000, actual 100000, overrun 0, utilization 100 (acceptance 1: a single comparison). Adding a second approved liquidation `L3` on `CTRL-1` with ₱150 → still one line, actual 115000, overrun 15000 (Review Focus 2). `L2` (Other) compares its own requested 30000 to actual 30000 per liquidation. A liquidation with `controlNo: "CTRL-X"` not in `ftiRequests` → actual stays in `actualCentavos`, `requestedCentavos: null` on its line, counted in `excluded.missingFti`, absent from utilization (acceptance 3). Zero requested → `excluded.zeroRequested`, utilization never `Infinity` or `NaN`. Category/search filters have no effect on the panel. Returns: approved, requested 100000, actual 60000, no return date → `UNRECORDED` due 40000; with `returnDate` and `returnEvidenceFileId` → `RETURNED`; `returnDate` only → still `UNRECORDED`; `returnAmountUnavailable: true` → `UNAVAILABLE`; actual ≥ requested → `NOT_APPLICABLE`.
- [ ] **Step 2:** Run; expect FAIL. Implement. Group FTI liquidations by `controlNo`; if a control number matches no FTI request, or a liquidation lacks items, record it under `flags.incomplete`; if the FTI request's `userId` differs from the liquidation owner, record under `flags.ambiguous` and exclude from utilization. Run; expect PASS. Commit.

### Task 5: Period comparison, insights and audit flags

**Files:**
- Create: `src/lib/expenseAnalytics/insights.ts`
- Test: `scripts/test-expense-analytics.cjs`

**Interfaces:**
- Consumes: `summarize`, `groupRows`, `ReceiptRow`, `BudgetPanel`, `ReturnsPanel`.
- Produces: `compare(current: number, baseline: number): { change: number; pct: number | null }` (`pct` null when baseline is 0); `buildInsights(args: { current: ReceiptRow[]; baseline: ReceiptRow[] | null; budget: BudgetPanel; returns: ReturnsPanel }): Insight[]` with `Insight { id: "MOVEMENT" | "TOP_SPENDER" | "TOP_CATEGORY" | "FUEL_SHARE" | "OVERRUN" | "UNRECORDED_RETURN"; text: string; supportingReceiptIds: string[] }`; `auditFlags(rows: ReceiptRow[]): AuditFlag[]` with `AuditFlag { kind: "MISSING_IMAGE" | "DUPLICATE_REFERENCE"; receiptItemIds: string[]; detail: string }`.

- [ ] **Step 1:** Failing assertions: `compare(500, 0)` → `{ change: 500, pct: null }`; `compare(150, 100)` → `{ change: 50, pct: 50 }`; `compare(50, 100)` → `{ change: -50, pct: -50 }`. On `FX`: top spender is `u1`; leading category is `PARK`; fuel share is the fuel centavos divided by the total, rounded to one decimal. Two receipts with the same nonblank reference, date and amount → one `DUPLICATE_REFERENCE` flag listing both ids; blank references never flag; a receipt with `imageUrl: ""` → `MISSING_IMAGE`. Every insight's `supportingReceiptIds` is nonempty or the insight is omitted. No unusual-spending or late-submission insight exists.
- [ ] **Step 2:** Run; expect FAIL. Implement (no AI, plain arithmetic). Run; expect PASS. Commit.

### Task 6: Access rule, data loader and report route

**Files:**
- Create: `src/lib/expenseAnalytics/access.ts`, `src/lib/expenseAnalytics/report.ts`, `src/app/api/reports/expense-analytics/route.ts`, `src/app/api/reports/expense-analytics/access/route.ts`
- Test: `scripts/test-expense-analytics.cjs`

**Interfaces:**
- Consumes: `isSuperAdmin`, `isProfitReportPositionTitle`, `normalizeTitle` pattern from `src/lib/profitReportAccess.ts`, `getDepartments`, `getPositions`, `requireAuthenticatedSession`.
- Produces: `resolveExpenseScope(args: { superAdmin: boolean; positionTitle: string; departmentId: number }): "ALL" | { departmentIds: number[] } | null` (pure, tested); `getExpenseScope(session: SessionUser): Promise<ReturnType<typeof resolveExpenseScope>>`; `buildReport(input: ReportInput, f: ReportFilters, scope: "ALL" | number[], today: string, comparison: ComparisonMode): ReportModel` in `report.ts`, where `ReportModel` bundles `summary`, `previous`, `compare` per measure, `groups` for all four groupings, `budget`, `returns`, `insights`, `audit`, `quality` (quality only when the viewer is a Superadmin), `generatedAt` and the effective filters; `loadReportInput(): Promise<ReportInput>` in `report.ts` calling the existing readers.
- Routes: `GET /api/reports/expense-analytics?from=&to=&basis=&source=&departments=&comparison=&compareFrom=&compareTo=` returns `ReportModel`; `GET .../access` returns `{ canAccess: boolean }`.

- [ ] **Step 1:** Failing assertions on `resolveExpenseScope`: `{ superAdmin: true }` → `"ALL"`; titles `CEO`, `CFO`, `COO`, `Chief Financial Officer` → `"ALL"`; `Manager` with `departmentId 1` → `{ departmentIds: [1] }`; `Technician`, empty title and unknown → `null`. Add a `buildReport` test: requesting department 2 as a dept-1 manager yields no rows (requested ids are intersected with scope before aggregating) and an empty `departmentIds` request defaults to the user's own scope. The route requires `requireAuthenticatedSession`, returns 403 when scope is `null`, 400 on invalid dates or basis, and sets `Cache-Control: private, no-store`.
- [ ] **Step 2:** Run; expect FAIL. Implement. Position title is matched case-insensitively with `[\s-]+` collapsed, like `getReturnAccess`. Run; expect PASS.
- [ ] **Step 3:** `npx tsc --noEmit -p .` expects no new errors, then `npm run lint -- src/lib/expenseAnalytics src/app/api/reports/expense-analytics`. Commit.

### Task 7: Sidebar Reports group and Executive Summary page

**Files:**
- Modify: `src/components/app-sidebar.tsx`
- Create: `src/app/dashboard/expense-analytics/page.tsx`, `src/components/expense-analytics/summary.tsx`, `src/components/expense-analytics/filter-bar.tsx`

**Interfaces:**
- Consumes: `ReportModel` from `/api/reports/expense-analytics`, `{ canAccess }` from `/access`.
- Produces: `<ExpenseSummary model onSelectMeasure={(m: "TOTAL" | "GAS" | "TOLL" | "MISC" | "BUDGET") => void} />`; `<FilterBar value onChange />` where `value` is the query-string filter set; page state `view: "summary" | "detail"` with `measure`.

- [ ] **Step 1:** Load the `dataviz` skill, read `PRODUCT.md`/`DESIGN.md`, and read the Next 16 docs for pages. Follow the existing `monthly-summary` page for gating (fetch `/access`, show a plain "no access" state).
- [ ] **Step 2:** Add a "Reports" section (or group) to `app-sidebar.tsx` with one item `Expense Analytics` → `/dashboard/expense-analytics`, shown only when `/api/reports/expense-analytics/access` returns `canAccess`, hidden for `viewOnly`. Do not add Shared Reports (Plan C).
- [ ] **Step 3:** Build the filter bar (department multi-select limited to the scope the API returned, period presets plus custom dates, date basis, status, source, comparison mode) showing the period, basis, source, generation time and `PHP`. Defaults per Global Constraints.
- [ ] **Step 4:** Build the summary: cards for total, gas, toll, miscellaneous, budget utilization (with `N/A` for a null `pct`), a recharts trend by month, category shares and top employees, plus items-for-review from `insights` and `audit`. Pending and rejected show separately from approved. Cards stack on phones. Clicking a card sets `measure` and switches to detail with the same filters; Back restores the summary and its scroll position.
- [ ] **Step 5:** Run `npm run dev`, open `/dashboard/expense-analytics` with the user's login at desktop and phone widths and confirm the summary, defaults, an `N/A` baseline and the no-access state. Report what you actually saw. Commit.

### Task 8: Detailed Analytics view

**Files:**
- Create: `src/components/expense-analytics/detail.tsx`
- Modify: `src/app/dashboard/expense-analytics/page.tsx`

**Interfaces:**
- Consumes: `ReportModel.groups` (all four groupings), `GroupNode`, `ReceiptRow`.
- Produces: `<ExpenseDetail model measure filters onBack />` with tabs Employee, Fuel, Miscellaneous, Budget, Audit.

- [ ] **Step 1:** Build the tree table: grouping selector (Employee default, Category, Month, FTI), expand all / collapse all, amounts and receipt counts per node, receipt rows with date, description, category, amount and references. Employee grouping expands Employee → Gas / Toll / Miscellaneous → misc category → receipts. FTI counts are labelled "distinct FTIs".
- [ ] **Step 2:** Add the table-page toolbar: search on the right, three inline filters (employee, category, status) plus a More menu, one Clear. On phones render expandable rows instead of a wide table.
- [ ] **Step 3:** Fuel tab (fuel spend by employee and FTI), Miscellaneous tab (totals per employee and a category matrix), Budget tab (budget and returns panels labelled "whole liquidations by approval date" with their effective filters), Audit tab (flags with links to the receipt rows). Receipt images open through `/api/images/drive/[fileId]` only; show the link when `imageUrl` exists, and let that route's session check decide.
- [ ] **Step 4:** Verify in the browser: every grouping's root total equals the summary total; expand/collapse all; search narrows; phone layout; Back returns to the summary. Run `npm run test:expense-analytics`, `npx tsc --noEmit -p .` and `npm run lint`. Commit.

### Task 9: Final verification

- [ ] **Step 1:** `npm run test:expense-analytics` passes all fixtures (acceptance checks 1-3, scope, comparisons, returns).
- [ ] **Step 2:** `git diff main --stat` shows no change to `liquidation-print-document.tsx`, print CSS, or any Sheets writer.
- [ ] **Step 3:** Hand off with the open confirmations from Global Constraints, and name Plan B (exports) and Plan C (shared links, Shared Reports, acceptance check 4) as next.
