# Warehouse stock lookup implementation plan

The [approved design](../specs/2026-12-02-warehouse-stock-view-design.md) uses the existing inventory response and table. Sol implements it in the current workspace.

- [x] Identify the pivot, inventory page, and shared table entry points.
- [x] Extend the inventory pivot tests for warehouse scope, safety stock, unknown balances, and negative totals. Run `npm run test:inventory` before adding the predicate.
- [x] Apply the stock predicate and category filter ahead of the table. Keep search and pagination in EntityTable. Add the visible mode switch, scope-specific empty state, and quantity labels in the inventory page.
- [x] Run inventory tests, targeted lint, TypeScript, and the Impeccable source detector.
- [ ] Verify the inventory screen with an authenticated browser session at desktop and mobile widths.
