# Page Frame and UI Consistency Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every dashboard page share one title rule, one start position, one block gap, one section-heading style and one badge size, using the sales invoices page as the reference, and finish the remaining sales invoices critique items.

**Architecture:** A new `PageFrame` wrapper owns spacing; the dashboard top bar owns the only visible page title; `EntityTable` and `DocumentRegisterHeader` align to the frame. Pages adopt it list-first, then forms/detail/admin. Sales invoices items (F9, F10, F12, F17, F18/F19) are separate tasks at the end.

**Tech Stack:** Next.js (App Router; this version differs from older docs, check `node_modules/next/dist/docs/` before touching routing APIs), React, Tailwind v4 tokens in `src/app/globals.css`, shadcn-style `src/components/ui/*`.

**Spec:** `docs/superpowers/specs/2026-12-21-page-frame-consistency-design.md`

## Global Constraints
- Printed and PDF documents must not change: do not edit `.print-scale`, `.liquidation-document`, `@media print` blocks, or any `*-print-*` / `*print-document*` component.
- Compact desktop scale stays: 11px body, 10px smallest, nothing below 10px on desktop; phone keeps default sizes. Use the shared Tailwind size classes, never hard-coded px.
- Table-page toolbar standard: search right, 3 inline filters plus More, one Clear.
- No new colours or shadows; only tokens already in `globals.css` and DESIGN.md.
- Login page (`.login-shell`) is not touched.
- Layout and styling only: no data, API or permission behaviour changes.
- Work on branch `feat/ui-overhaul`. Do not commit unless the user asks; leave changes in the working tree and report.
- Dev server hygiene: if you start `next dev`, stop it by process id when done and check for orphan `.next\dev\build` node workers.

## Review Focus
- A register page whose only visible name was the in-page heading (tab names, "Stock on Hand") must still show a sensible top bar title: expected, set through `useDashboardPageTitle`, never a blank or a raw URL slug.
- `EntityTable` pages that pass `headerActions` but now hide the heading: actions must still align right and wrap on phone, not float left or overlap.
- Shortcuts `/` and `N` must never fire while typing in an input, textarea, select, contenteditable, or while any dialog/popover is open; Ctrl+Enter only submits when the form is valid.
- The split create dialog: a validation error in a step the user is not on must move them to that step and show the error; Save as Draft and Create Invoice must still send the same payload as before.
- Pages with their own `<h1>` styling (analytics, report pages) must keep a single h1 for screen readers after the heading rule changes.

---

## File Structure
- Create `src/components/layout/page-frame.tsx` (PageFrame, SECTION_HEADING).
- Modify `src/components/ui/entity-table.tsx` (heading rule, header actions row).
- Modify `src/components/document-register-header.tsx` only if spacing differs from the frame.
- Modify the ~45 page files listed per task.
- Create `src/lib/shortcuts.ts` and `scripts/shortcut-tests/` (pure helper + test, mirroring `scripts/warehouse-tests/`).
- Modify `DESIGN.md`.

### Task 1: PageFrame and the title rule
**Files:** Create `src/components/layout/page-frame.tsx`; Modify `src/components/ui/entity-table.tsx`
**Interfaces:**
- Produces: `export function PageFrame({ children, className }: { children: ReactNode; className?: string }): JSX.Element` (renders `<div className={cn("min-w-0 space-y-6", className)}>`, the sales invoices rhythm); `export const SECTION_HEADING = "text-lg font-semibold"`; `EntityTable` prop `showTitle?: boolean` (default `false`).
- [ ] **Step 1:** Create `PageFrame` and `SECTION_HEADING` as above.
- [ ] **Step 2:** In `EntityTable`, render the `<h1>` always but with `sr-only` unless `showTitle` is true; keep `hideHeader` behaviour. When the title is sr-only, make the header row `sm:justify-end` so `headerActions` / Create New stay on the right.
- [ ] **Step 3:** Verify: `node node_modules/typescript/bin/tsc --noEmit -p .` exits 0.

### Task 2: Top bar titles that match each page
**Files:** Modify each page where the EntityTable `title` (or removed heading) differs from the URL-derived title in `src/components/dashboard-page-title.tsx`
**Interfaces:** Consumes `useDashboardPageTitle(title: string | undefined): void` from `@/components/dashboard-page-title`.
- [ ] **Step 1:** For every page in the lists below, compare its heading text with `titleFor(segment)`. Where they differ, call `useDashboardPageTitle(<heading text>)` at the top of the client component (inventory: "Stock on Hand"). Pages: collections, customer-prices, customers, document-tracker, field-travel-itinerary, inventory, location-addresses, payment-terms, positions, product-categories, product-units, products, service-reports, stock-releases, stock-transfers, supplier-products, suppliers, user-approvers, users, vehicles, warehouses.
- [ ] **Step 2:** Verify with tsc (exit 0). Record the pages you changed in the final report.

### Task 3: Adopt PageFrame on list pages
**Files:** The 21 pages in Task 2 plus the `hideHeader` EntityTable pages and the 8 `DocumentRegisterHeader` registers (companies, delivery-releases, proforma-invoices, purchase-orders, purchase-requests, quotations, sales-orders, service-invoices via `service-invoices-client.tsx`).
**Interfaces:** Consumes `PageFrame` from Task 1.
- [ ] **Step 1:** Replace each page's outermost wrapper `div` (`space-y-*`, `p-*`, `container`, `max-w-*`) with `<PageFrame>`; keep inner structure. Remove page-level top padding/margins that move content lower than the sales invoices page.
- [ ] **Step 2:** On `service-invoices-client.tsx` replace `<div className="space-y-6 min-w-0">` with `<PageFrame>` (visual no-op).
- [ ] **Step 3:** Verify tsc exit 0 and `git diff --stat` shows no print component files.

### Task 4: Raw-table list pages
**Files:** `contract-analytics/page.tsx`, `customer-contracts/page.tsx`, `field-travel-itinerary/page.tsx`, `fti-summary-report/page.tsx`, `monthly-summary/page.tsx`, `shared-reports/page.tsx`, `stock-releases/page.tsx`, `stock-transfers/page.tsx`, `technician-earnings/page.tsx`, `admin/mirror/mirror-status-client.tsx` (all under `src/app/dashboard/`)
- [ ] **Step 1:** For each, wrap the hand-drawn table in the same card shell `EntityTable` uses (`rounded-xl border border-border/70 bg-card p-4 shadow-card`), keep its own columns, and replace its own `<h1>` with the frame/top-bar rule (sr-only h1 retained). Do not convert to `EntityTable` unless the page already has its filter/pagination logic compatible; note any page left as is.
- [ ] **Step 2:** Verify tsc exit 0.

### Task 5: Heading scale and badge size
**Files:** The ~21 `<h1>` files listed by `grep -rl "<h1" src/app --include=*.tsx` (excluding print views); the `Badge` overrides found by `grep -rn "<Badge[^>]*className" src`
- [ ] **Step 1:** Register/list pages: make the `<h1>` `sr-only`. Section titles inside cards/tabs: use `SECTION_HEADING`. Replace `text-2xl`/`text-xl` heading variants; keep one h1 per screen.
- [ ] **Step 2:** Remove `text-xs`, `h-4`, `h-5` size overrides on `Badge` (keep colour overrides) so every badge uses the component's size.
- [ ] **Step 3:** Verify tsc exit 0; `grep -rn "text-2xl" src/app/dashboard --include=*.tsx` shows no page headings left.

### Task 6: Forms, detail and settings pages (phase two)
**Files:** `sales-orders/new`, `sales-orders/[id]` and `[id]/edit`, `service-reports/new`, `[id]`, `[id]/edit`, `[id]/acknowledge`, `account`, `admin/*`, `stock-approvals`, `fti-fuel-price`, `expense-analytics`, `contract-releases`, `quotations`, `dashboard/page.tsx`
- [ ] **Step 1:** Wrap in `PageFrame`, apply the Task 5 heading rules, and set top bar titles via `useDashboardPageTitle` where a record title is better than the slug (document number for detail pages).
- [ ] **Step 2:** Verify tsc exit 0. Print previews/documents untouched (`git diff --stat` contains no `print` files).

### Task 7: Sales invoices F12 and F17
**Files:** `src/app/dashboard/service-invoices/service-invoices-client.tsx`
- [ ] **Step 1 (F12):** In the status column cell (~line 1230) move the status reason and replacement link into the existing status tooltip/`ExplainedBadge`; in the customer cell keep the DR/SO links on one line. Rows should read as two compact lines.
- [ ] **Step 2 (F17):** Wrap the Summary tab content (~line 2505) in the same card shell as the table (`rounded-xl border border-border/70 bg-card p-4 shadow-card`) and drop its own `rounded-md border bg-card p-4` wrapper.
- [ ] **Step 3:** Verify tsc exit 0.

### Task 8: Keyboard shortcuts (F10)
**Files:** Create `src/lib/shortcuts.ts`, `scripts/shortcut-tests/`; Modify `service-invoices-client.tsx`
**Interfaces:** Produces `export function shortcutAction(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; target: { tagName?: string; isContentEditable?: boolean } | null }, dialogOpen: boolean): "search" | "create" | "submit" | null`.
- [ ] **Step 1:** Write the test first in `scripts/shortcut-tests/` (copy the structure of `scripts/warehouse-tests/`) asserting: `/` with body target returns `"search"`; `n` returns `"create"`; `/` and `n` with an `INPUT`, `TEXTAREA`, `SELECT` or contenteditable target return `null`; any key with `dialogOpen` true returns `null` except `Enter` with `ctrlKey` which returns `"submit"`; modified keys (`ctrlKey` + `n`) return `null`.
- [ ] **Step 2:** Run it and confirm it fails (helper missing).
- [ ] **Step 3:** Implement `shortcutAction` in `src/lib/shortcuts.ts`; rerun until it passes.
- [ ] **Step 4:** Wire it into the client with one `keydown` listener (effect, cleaned up): `"search"` focuses the search input, `"create"` calls `openCreateModal` (not for `viewOnly`), `"submit"` triggers the create button only when `!createBlocked`. Add the hints to the Create New and search tooltips.

### Task 9: Split the create dialog (F9)
**Files:** `service-invoices-client.tsx` (create dialog ~line 2613 onward)
- [ ] **Step 1:** Add a `step` state (`"reference" | "items" | "totals"`) and render the existing field groups in three steps: Reference and paper number first, Customer and items, Totals and sign-off. Reuse the existing field JSX and state; do not change the payload.
- [ ] **Step 2:** Footer: Back/Next on steps 1-2; on the last step keep Save as Draft and Create Invoice exactly as today. Save as Draft stays available on every step.
- [ ] **Step 3:** When `showErrors` is set, move `step` to the first step containing an invalid field and show its error inline; Ctrl+Enter submits only on the last step.
- [ ] **Step 4:** Verify tsc exit 0.

### Task 10: DESIGN.md and final verification
**Files:** `DESIGN.md`
- [ ] **Step 1 (F18/F19):** Update DESIGN.md: gradient primary button (`--primary-from`/`--primary-to`), button height 24px desktop, Status Tile as white card with per-status icon chip, active nav pill with left accent bar, Cancelled is slate on tile and badge, new `--primary`/`--background`/`--sidebar-accent` values, PageFrame and the one-title rule.
- [ ] **Step 2:** Run `node node_modules/typescript/bin/tsc --noEmit -p .` (exit 0) and `npm run build` (exit 0); run the shortcut test.
- [ ] **Step 3:** Confirm `git diff --name-only` has no print documents or `@media print` edits; stop any dev server you started by PID and verify no orphan `.next\dev\build` workers remain.
- [ ] **Step 4:** Report to the user which pages changed and which need their eyes (signed-in light/dark check of list pages and print previews).
