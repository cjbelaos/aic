# Expense Analytics, Plan B: Excel, PDF and Print Exports

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (chosen: native, inline) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Export the Expense Analytics report to Excel, PDF and Print for Current View, Complete Report or Custom sections, with identical totals, effective filters and generation time in every format.

**Architecture:** One pure function turns a `ReportModel` into ordered `ExportTable`s (the 12 spec sections). Excel and PDF renderers consume the same tables on the server, behind one authorized route that builds the report with `buildReport`. Print renders the PDF and opens the browser print dialog. Plan C reuses the tables and renderers behind share tokens.

**Tech Stack:** exceljs (installed), @react-pdf/renderer (installed, see `src/lib/ftiPdf.tsx`), Node `assert` harness in `scripts/test-expense-analytics.cjs`.

**Spec:** `docs/superpowers/specs/2026-12-21-expense-analytics-design.md` ("Export contract"). **Plan A:** `docs/superpowers/plans/2026-12-21-expense-analytics-core.md` (already on this branch).

## Global Constraints

- Same totals, effective filters and generation time (`model.generatedAt`) in all formats; every export shows the effective filters, including the Budget and Returns panels' own (whole liquidations by approval date; category and search do not apply).
- Excel amounts are numeric PHP values (`centavos / 100`, number format `"₱"#,##0.00`), with totals, filters, frozen headers and **safe text cells**: any text starting with `=`, `+`, `-` or `@` is prefixed with an apostrophe-safe guard (a leading `'`).
- Excel sheets, in order: Executive Summary, Employee Breakdown, Gas Expenses, Toll Expenses, Miscellaneous Matrix, Monthly Trends, Period Comparison, Budget vs Actual, Cash Returns, Audit Exceptions, FTI Breakdown, Detailed Transactions.
- PDF and Print: repeated table headers, page numbers, readable paginated tables, company logo (`public/logo.png`), rule-based insights.
- Receipt links are off by default and appear only when the request sets `receiptLinks=1`. Never return hidden fields.
- Reuse `getExpenseScope`, `loadReportInput` and `buildReport`; the export route enforces the same 403 rule as the report route and sets `Cache-Control: private, no-store`.
- Work on branch `feat/expense-analytics`. Read-only feature: no writes to Sheets.

## Review Focus

1. A description beginning with `=` (e.g. `=HYPERLINK(...)`) lands in Excel as inert text (Task 2).
2. A selection with zero rows: every sheet still has headers and a zero total, no crash, no `NaN` (Task 1).
3. Custom selection with an unknown section id is rejected with 400, not silently ignored (Task 4).
4. Excel total of Detailed Transactions equals the Executive Summary total and the PDF's total (Tasks 1-3).
5. A user outside scope requesting an export gets 403 and no bytes (Task 4).

---

### Task 1: Export tables

**Files:**
- Create: `src/lib/expenseAnalytics/exportTables.ts`
- Test: `scripts/test-expense-analytics.cjs`

**Interfaces:**
- Consumes: `ReportModel`, `groupRows`, `peso` rules.
- Produces: `type SectionId = "EXECUTIVE_SUMMARY" | "EMPLOYEE" | "GAS" | "TOLL" | "MISC_MATRIX" | "TRENDS" | "COMPARISON" | "BUDGET" | "RETURNS" | "AUDIT" | "FTI" | "TRANSACTIONS"`; `const SECTIONS: { id: SectionId; sheet: string }[]` (spec order and names); `type ColumnType = "text" | "peso" | "int" | "pct"`; `interface ExportTable { id: SectionId; sheet: string; columns: { header: string; type: ColumnType; width: number }[]; rows: (string | number | null)[][]; totals?: (string | number | null)[]; notes: string[] }` (peso cells hold centavos; `null` renders blank/N/A); `buildExportTables(model: ReportModel, sections: SectionId[], opts?: { receiptLinks?: boolean }): ExportTable[]`; `effectiveFilterLines(model: ReportModel): string[]`.

- [ ] **Step 1:** Failing test on the `FX` fixture (December, approval basis, ALL): `buildExportTables(model, all ids)` returns 12 tables in spec order; the Detailed Transactions total equals `model.summary.totalCentavos` (100000... use the basis in the test) and equals the Employee Breakdown total, the FTI Breakdown total and the Gas + Toll + Misc Matrix totals; Executive Summary rows include each insight text; Period Comparison shows `null` percentage for a zero baseline; Budget table `notes` contain "whole liquidations by approval date"; an empty model (filters matching nothing) yields tables with zero totals and no `NaN`; `receiptLinks` off omits the link column and on adds it.
- [ ] **Step 2:** Run; expect FAIL. Implement, one small builder per section, built from `model.groups`, `model.receipts`, `model.budget`, `model.returns`, `model.audit`, `model.compare`. Run; expect PASS. Commit.

### Task 2: Excel renderer

**Files:**
- Create: `src/lib/expenseAnalytics/exportXlsx.ts`
- Test: `scripts/test-expense-analytics.cjs`

**Interfaces:**
- Consumes: `ExportTable`, `effectiveFilterLines`.
- Produces: `safeText(value: string): string`; `renderXlsx(tables: ExportTable[], meta: { title: string; generatedAt: string; filterLines: string[]; logo?: Buffer }): Promise<Buffer>`.

- [ ] **Step 1:** Failing tests: `safeText("=HYPERLINK(1)") === "'=HYPERLINK(1)"`, same for `+`, `-`, `@`, and `safeText("Ana") === "Ana"`. Render the fixture tables, reload with `ExcelJS.Workbook().xlsx.load`: sheet names match `SECTIONS`; a peso cell is `typeof number` and equals `centavos / 100` with the peso `numFmt`; each sheet's header row is frozen (`views[0].ySplit >= 1`); filters and generation time appear in the first rows of every sheet; a description of `=1+1` is stored as a string cell, not a formula.
- [ ] **Step 2:** Run; expect FAIL. Implement with exceljs: title/filter rows on top, header row bold and frozen, totals row bold, `null` peso/pct cells show `N/A`, logo via `workbook.addImage` when provided. Run; expect PASS. Commit.

### Task 3: PDF renderer

**Files:**
- Create: `src/lib/expenseAnalytics/exportPdf.tsx`
- Test: `scripts/test-expense-analytics.cjs`

**Interfaces:**
- Consumes: `ExportTable`, `ReportModel`.
- Produces: `renderPdf(tables: ExportTable[], meta: { title: string; generatedAt: string; filterLines: string[]; trend?: { label: string; centavos: number }[] }): Promise<Buffer>`. Landscape A4, header row `fixed` per page, page numbers footer, logo from `public/logo.png`, a bar chart drawn from `trend` on the first page.

- [ ] **Step 1:** Failing test: `renderPdf` of the fixture tables returns a buffer starting with `%PDF`, larger than 2 KB; rendering an empty-rows table does not throw.
- [ ] **Step 2:** Run; expect FAIL. Implement following `src/lib/ftiPdf.tsx` conventions. Run; expect PASS. Commit.

### Task 4: Export route

**Files:**
- Create: `src/lib/expenseAnalytics/requestParams.ts`, `src/lib/expenseAnalytics/exportSelection.ts`, `src/app/api/reports/expense-analytics/export/route.ts`
- Modify: `src/app/api/reports/expense-analytics/route.ts` (use the shared parser)
- Test: `scripts/test-expense-analytics.cjs`

**Interfaces:**
- Produces: `parseReportParams(q: URLSearchParams, today: string): { ok: true; filters: ReportFilters; comparison: ComparisonMode; customRange?: DateRange } | { ok: false; error: string }` (the validation currently inline in the report route); `resolveSelection(mode: "current" | "complete" | "custom", view: string, sections: string[]): SectionId[] | null` (`null` = invalid section id).
- Route: `GET /api/reports/expense-analytics/export?format=xlsx|pdf&selection=current|complete|custom&view=<summary|employee|fuel|misc|budget|audit>&sections=A,B&receiptLinks=0|1&<report params>`; returns the file with `Content-Disposition: attachment` (PDF also `inline` when `inline=1` for Print), 400 on bad input, 403 out of scope.

- [ ] **Step 1:** Failing tests: `parseReportParams` rejects `from > to`, bad basis and `comparison=CUSTOM` without dates; accepts defaults. `resolveSelection("complete", …)` returns all 12 ids; `("custom", "", ["GAS","NOPE"])` returns `null`; `("current", "budget", [])` returns `["BUDGET","RETURNS"]`; `("current", "summary", [])` returns Executive Summary, Trends and Comparison.
- [ ] **Step 2:** Run; expect FAIL. Implement; the route builds the report exactly like the report route, then tables, then the renderer. Run tests; expect PASS. `npx tsc --noEmit -p .` shows no new errors; eslint clean. Commit.

### Task 5: Export controls and Print

**Files:**
- Create: `src/components/expense-analytics/export-menu.tsx`
- Modify: `src/app/dashboard/expense-analytics/page.tsx`, `src/components/expense-analytics/detail.tsx` (report the active tab via `onTabChange`)

**Interfaces:**
- Produces: `<ExportMenu query={ExpenseQuery} view={string} />`: format (Excel, PDF, Print), selection (Current View, Complete Report, Custom with section checkboxes), receipt-links checkbox (off). Downloads via an anchor to the export URL; Print fetches the PDF with `inline=1`, opens it in a hidden iframe and calls `print()`.

- [ ] **Step 1:** Build the menu; lift the detail tab to the page so Current View knows it. eslint and `tsc` clean.
- [ ] **Step 2:** Run all of `npm run test:expense-analytics`; expect PASS. State plainly that browser verification is blocked by the missing `pg` module. Commit.

### Task 6: Final check

- [ ] `npm run test:expense-analytics` passes; `git diff main --stat` shows no change to the liquidation print document or any Sheets writer; hand off naming Plan C.
