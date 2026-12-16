# DR Sales Order Prefill Implementation Plan

**Goal:** Say why a Sales Order fills in nothing, warn about unfinished DRs, and mark finished orders in the picker.

**Spec:** `docs/superpowers/specs/2026-12-16-dr-sales-order-prefill-design.md`

**Execution:** inline, in this session.

## Global constraints

- Printed documents do not change.
- The warning never blocks saving.
- No service lines are added to a DR.

## Review focus

- Order with only service lines: must not claim "all products delivered".
- Stale note after switching order, reference type, or reopening the form.
- Editing a draft: it must not warn about itself.
- Fractional quantities (0.1 + 0.2 style remainders).

## Task 1: Pure logic

`src/lib/deliverySalesOrderLines.ts`, tested in `scripts/delivery-release-tests/sales-order-lines-test.ts`.

- `remainingQty(line): number` (rounded to 2 decimals, never below 0)
- `isDeliverableProductLine(line): boolean` (PRODUCT, ACTIVE, remaining > 0)
- `deliveryPrefillNotes(order, orderLines, receipts, currentDrNumber?) => { emptyReason: string; skippedServices: string[]; heldWarnings: string[] }`

Failing test first, then implement.

## Task 2: List flag

`hasDeliverable: boolean` on `OrderRowView` (both declarations), set in `listOrders`.

## Task 3: DR page

`src/app/dashboard/delivery-releases/page.tsx` and `delivery-release-reference-field.tsx`: load 1000 confirmed orders, label and sort finished ones, show the notes under the picker.

## Verify

Test script, `tsc --noEmit`, eslint on touched files, then a browser check.
