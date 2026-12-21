# Shared page frame and UI consistency (design)

Status: approved by the user on 2026-12-21 (approach, scope and decisions below). Not yet committed.

## Intent
Staff move between ~49 dashboard sections. The sales invoices page is the reference look; every page should feel like the same product: same title handling, same start position under the top bar, same spacing between blocks, same badge size, same heading style. The user's reason: "make it more beautiful" and consistent across all pages.

## Goals
- One page title per screen, owned by the top bar. In-page heading is sr-only on register pages.
- Every dashboard page starts at the same height under the top bar and uses one vertical gap between blocks.
- Registers share one frame: tiles (if the page has status tiles) or toolbar first, action buttons on the right of that first row, then the table card.
- One heading style for real in-page sections (tab or card titles); one badge size.
- List pages first, then forms, detail screens, settings/admin pages.
- Finish the remaining critique items on the sales invoices page: F9 split create dialog, F10 keyboard shortcuts, F12 row density, F17 summary tab shell, F18/F19 DESIGN.md update.

## Non-goals
- No change to printed or PDF documents (`print-scale` roots, `.liquidation-document`, print CSS).
- No change to the compact desktop scale (11px body, 10px smallest) or phone sizes.
- No new colours or shadows beyond what is already in DESIGN.md and globals.css.
- No behaviour or data changes; layout and styling only (the success-dialog/wording changes already made stay).
- Login page (`.login-shell`) is not restyled.

## Constraints
- Table-page toolbar standard: search right, 3 inline filters plus More, one Clear.
- The dashboard layout (`src/app/dashboard/layout.tsx`) already gives every page the same side/top padding; page-level wrappers are what differ.
- Findings from recon: 31 files use `EntityTable` (22 show its own `<h1>` heading, 9 pass `hideHeader`); 8 registers use `DocumentRegisterHeader`; 16 files draw raw tables; 21 files have an `<h1>` in 5+ different sizes; page wrappers use space-y-1.5/2/4/6.
- Dev-server note: Next dev on this machine spawned ~500 orphan workers once; clean up any server started during verification.

## Approaches considered
1. **Shared page frame (chosen).** A small `PageFrame` wrapper owns spacing and title rules; `EntityTable` and `DocumentRegisterHeader` align to it; pages adopt it incrementally. One place to change later; incremental risk.
2. Tables and badges only. Least risk but leaves page spacing and titles inconsistent, which is the visible problem.
3. Rewrite every page by hand. Most control, highest risk and cost, drifts again.

## Decisions (user-approved)
- Scope: every dashboard page, list pages first.
- Page title lives in the top bar; a page that needs a better name than its URL sets it through the existing `useDashboardPageTitle` override (e.g. Inventory page: "Stock on Hand").
- `PageFrame` sets a single block gap (the sales invoices page's `space-y-6` rhythm, adjusted if it looks too loose at 11px) and the first-block offset.
- `EntityTable` stops rendering a visible duplicate `<h1>` by default; headerActions move to the first row.
- Heading scale for in-page sections is one class set, replacing text-lg/xl/2xl variants.

## Left to the builder (marked as calls to verify)
- Exact gap value and heading class (start from the sales invoices page values).
- How to migrate the 16 raw-table pages (wrap in the shared table card vs convert to `EntityTable`).
- Where `PageFrame` lives (`src/components/layout/page-frame.tsx` suggested) and its props.
- Keyboard shortcuts design for F10: `/` focuses search, `N` opens Create New (ignored while typing), Ctrl+Enter submits the create dialog when valid.
- F9: split the ~20-field create dialog into steps (Reference, Customer and items, Totals and sign-off) with the paper-number field first; keep all existing validation and drafts working.
- F12: move status reason and replacement text out of the status cell into a tooltip/preview; keep DR/SO links on one line.
- F17: render the Summary tab inside the same card shell as the table.
- F18/F19: update DESIGN.md (button height, gradient primary, Status Tile as white card with chip, active nav, Cancelled slate) after the pilot is approved.

## Verification
- Type-check (`tsc --noEmit`) and a production build.
- Screenshots need a signed-in session; the user checks list pages in light and dark. Print previews must look unchanged.
