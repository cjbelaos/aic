# Turn off stock deduction on Delivery Receipts: short design

Status: approved

## Intent
Tracking stock against Delivery Receipts does not match actual stock yet and slows down printing a
DR. Stop the automatic deduction for now, in a way that can be switched back on.

## Behaviour while off
- A new DR from any page: no deduction, stock check, blocking or approval hold.
- Delivery Release and Contract Release forms: no warehouse fields or stock hints.
- DRs that already deducted stock stay deducted.
- Drafts, rejected and waiting-for-approval DRs can be saved, resubmitted or approved without
  deducting.
- An older, already-deducted DR keeps its warehouse; edits and cancelling still change its
  deduction. Edits are not stock-checked, so a balance can go below zero.
- Manual stock entries, transfers, stock releases, contract and Sales Order delivered quantities:
  unchanged.
- Balances overstate real stock from the switch-off date.

## Approaches
1. **Save such DRs with no warehouse**, which already means "outside inventory". No new column; they
   stay uncounted after the switch goes back on. **Chosen.**
2. Ignore DR lines in the balance calculation. Would also undo past deductions.
3. Turn off "Track inventory" per category. No code, but hides the products from Inventory and the
   forms still ask for a warehouse.

## Build notes
- Switch: `DR_STOCK_DEDUCTION` in `src/lib/inventory/deductionSwitch.ts`.
- `guardedDrWrite` skips the check but keeps the inventory lock (contract release ids rely on it).
- "Already deducted" means a stored status of created, printed or completed, with a warehouse. On
  such a DR the edit form still shows its warehouse fields so a split stays consistent.
- Switching back on: set the constant to `true`, deploy, and take a fresh opening count.

## Done when
A DR can be created and printed from both release pages without choosing a warehouse, and inventory
balances do not change; with the switch on, behaviour is as before.
