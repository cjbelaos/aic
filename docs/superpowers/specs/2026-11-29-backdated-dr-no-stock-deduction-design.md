# Backdated DRs skip stock deduction (before opening count)

Date: 2026-11-29 · Size: small change

## Intent

A technician did PMS at HEALTHSERV LOS BANOS MEDICAL CENTER in October 2026, but no DR or
Service Invoice was made at the time. Parts physically left the warehouse in October, and the
stock count (opening) was taken **after** that PMS, so current on-hand already reflects the
missing parts. Chris needs to create the October DR now (via Delivery Releases or a Contract
Release) without it deducting stock a second time.

## Today

- On-hand is derived: StockMovements minus counted DR lines (`computeBalances`,
  `src/lib/inventory/domain.ts`). A DR line dated before that product's opening date at that
  warehouse is **already excluded** from the balance.
- But `guardDrStock` (`src/lib/inventory/service.ts`) throws "cannot be delivered before its
  opening count date", so such a DR cannot be saved at all.
- The stock check (`checkLines`) ignores dates, so a pre-opening line would also be wrongly
  checked against today's on-hand.

## Goals

- A DR (from Delivery Releases or a Contract Release) dated before a product's opening count at
  its warehouse saves normally; those lines do not deduct stock and are not stock-checked.
- Decided per line part (product × warehouse): parts on/after the opening date still deduct and
  are checked as today.
- Before saving, the form shows which items won't be deducted and why.

## Non-goals / anti-goals

- No manual "don't deduct" switch, no new DeliveryReceipts column.
- No change to Stock Transfers (they keep the opening-date block).
- No change to Service Invoices or Contract Release period counting (a release's DR still
  counts toward the contract period by DR status).
- Anti-goal: a DR dated on/after the opening count must never skip deduction.

## Approaches

1. **Auto-skip pre-opening lines (picked).** Reuse the existing balance rule; remove the save
   block; exclude those parts from the stock check; show a notice. No schema change, applies to
   both DR and Contract Release since they share `guardDrStock` and `useStockCheck`.
2. Manual "Don't deduct stock" checkbox: new column + permission question; easy to misuse.
3. Option 1 limited to Managers/Admins: extra gate Chris did not want.

Chris picked 1: it matches the real situation and can neither double-count nor skip a real
deduction.

## Design

- **Domain:** a pure helper splits DR check parts into `counted` and `beforeOpening` using
  `dateBeforeOpening`. `StockCheck` gains an optional `skipped` list
  (`{ warehouseId, productId, requested, openingDate }`).
- **guardDrStock:** replace the throw with the split; run `checkLines` on counted parts only;
  return `skipped` in the check. Status resolution unchanged (all-skipped DR → `created`).
- **Preview:** `/api/inventory/check` and `useStockCheck` accept an optional `date`; when given,
  the same split is applied so hints match the save.
- **UI:** Delivery Releases page and Contract Release sheet pass the DR date and show a notice:
  "N item(s) won't be deducted from stock — DR date is before the stock count date (<date>) at
  <warehouse>." Per-line hint "Not deducted (before stock count)" on those lines.
- **Edits:** existing guard re-runs on edit, so moving a DR's date onto/after the opening date
  makes it deduct again (and be stock-checked). Builder's call: no extra handling.
- **Tests:** domain tests for the split and for `computeBalances` agreement; guard no longer
  blocks pre-opening DRs; mixed DR deducts only post-opening parts.

## Left to the builder

Exact notice wording/placement, helper names, test file locations.
