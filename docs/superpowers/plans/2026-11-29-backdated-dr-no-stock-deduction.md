# Backdated DR No Stock Deduction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** DRs dated before a product's opening count save normally; those parts neither deduct stock nor get stock-checked, and the form says so.

**Architecture:** One pure domain function `checkDrParts` splits DR parts into counted vs. before-opening and stock-checks only the counted ones. `guardDrStock` (save) and `previewCheck` (form hint) both call it, so save and preview agree. `computeBalances` is untouched: it already ignores pre-opening DR lines.

**Tech Stack:** Next.js 16, TypeScript, Google Sheets, node:assert focused tests (`npm run test:inventory`).

**Spec:** `docs/superpowers/specs/2026-11-29-backdated-dr-no-stock-deduction-design.md`

## Global Constraints

- No new DeliveryReceipts column; no manual switch.
- Stock Transfers keep the opening-date block (`checkTransferStock` unchanged).
- A part dated on/after its opening date must still deduct and be checked.

## Review Focus

- Mixed DR (one part pre-opening, one post) → only the post part is checked; covered in Task 1 test.
- Unreadable DR date → fail closed: counted and checked (matches `computeBalances`); Task 1 test.
- Product with no opening at that warehouse → counted (existing behavior: untracked-balance path); Task 1 test.
- Same product split across two warehouses with different opening dates → decided per warehouse; Task 1 test.
- Preview without a date (Stock Transfers) → unchanged `checkLines` behavior; Task 2 keeps the old path.

---

### Task 1: Domain split + guard

**Files:**
- Modify: `src/lib/inventory/domain.ts` (StockCheck type, new `checkDrParts`)
- Modify: `src/lib/inventory/service.ts` (`guardDrStock`, `previewCheck`)
- Test: `scripts/inventory-tests/domain-test.ts`

**Interfaces:**
- Produces: `interface SkippedLine { warehouseId: string; productId: string; requested: number; openingDate: string }`; `StockCheck.skipped?: SkippedLine[]`;
  `checkDrParts(balances, warehouseId, parts: { warehouseId?: string; productId?: string; quantity: number }[], trackedProductIds, date: string): StockCheck` — parts with a tracked product and `dateBeforeOpening` true are aggregated per (warehouse, product) into `skipped`; the rest go through `checkLines`. `skipped` is present only when non-empty.
- `previewCheck` input gains `date?: string`; with a date it uses `checkDrParts`, otherwise `checkLines`.

- [ ] Step 1: Tests in domain-test.ts (opening on 2026-11-20 at W1/P1, 10 on hand):
  - `checkDrParts(b, "W1", [{productId:"P1",quantity:50}], tracked, "2026-10-15")` → `result "ok"`, `lines` empty, `skipped` = `[{warehouseId:"W1",productId:"P1",requested:50,openingDate:"2026-11-20"}]`.
  - Same with date `"2026-11-21"` → `result "blocked"`, no `skipped`.
  - Mixed: P1 at W1 qty 50 + P2 (no opening) qty 1, date 2026-10-15 → P1 skipped, P2 in `lines`.
  - Unreadable date `"Oct 15"` → not skipped (P1 qty 50 blocked).
  - Split warehouse: W2 opening 2026-10-01 for P1 with 5 → part at W2 qty 3 dated 2026-10-15 is checked, W1 part skipped.
- [ ] Step 2: `npm run test:inventory` → FAIL (`checkDrParts` not exported).
- [ ] Step 3: Implement `checkDrParts` in domain.ts. In `guardDrStock` remove the before-opening throw loop and replace `checkLines(balances, input.warehouseId, parts, tracked)` with `checkDrParts(..., input.date)`. In `previewCheck` add the optional date branch.
- [ ] Step 4: `npm run test:inventory` → PASS.
- [ ] Step 5: Commit `feat(inventory): backdated DR parts before opening count skip stock`.

### Task 2: Preview route + hook + UI notice

**Files:**
- Modify: `src/app/api/inventory/check/route.ts` (accept `date`)
- Modify: `src/components/inventory/dr-stock.tsx` (`useStockCheck` `date?: string` input, included in key; `StockLineHint` shows skipped; new `SkippedStockNotice`)
- Modify: `src/app/dashboard/delivery-releases/page.tsx`, `src/app/dashboard/contract-releases/release-sheet.tsx` (pass DR date; render notice)

**Interfaces:**
- Consumes: `StockCheck.skipped` from Task 1.
- Produces: `SkippedStockNotice({ check, warehouseName, productName })` renders nothing when no skipped lines, else an amber notice: "N item(s) won't be deducted from stock — DR date is before the stock count date." followed by one line per skipped item: "<product> at <warehouse> (stock count <openingDate>)".
- `StockLineHint`: when the product/warehouse is in `check.skipped`, show muted "Not deducted (before stock count <openingDate>)".

- [ ] Step 1: Implement route/hook/components; wire both forms (place the notice above the save button area).
- [ ] Step 2: `npx tsc --noEmit -p .` and `npx eslint` on changed files → clean.
- [ ] Step 3: `npm run test:inventory && npm run test:delivery-releases && npm run test:contract-releases` → PASS.
- [ ] Step 4: Commit `feat(dr): show items not deducted for DRs dated before stock count`.
