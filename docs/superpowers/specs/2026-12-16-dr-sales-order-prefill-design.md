# Delivery Receipt: filling items from a Sales Order

Status: awaiting approval

## Why

Picking a Sales Order on a Delivery Receipt should give a receipt that is ready to check and save, without retyping. The fill already exists, but it adds nothing and says nothing when an order has no products left (example: AIC-SO-2026-1420, whose products are all delivered and whose open lines are services). 70 of 174 confirmed orders would come up empty this way (checked 2026-12-16).

## Behaviour

Applies to both Create and Edit.

1. **Fill only what is left.** Active product lines with quantity remaining, at the remaining quantity. Unchanged from today.
2. **Say what was left out**, under the order picker:
   - No products left: "Nothing to add: all products on this order are delivered."
   - Active service lines not yet delivered: "Not added (services):" with description, quantity and unit. Shown whether or not products were filled in.
3. **Warn about unfinished receipts.** If another draft or waiting-for-approval DR on this order already holds a filled-in line, name it, for example "DR 1234 (draft) already has 4 SK of SILICA SAND." The full remaining quantity is still filled in and saving is not blocked. When editing, the DR being edited is ignored.
4. **Order dropdown.** Every confirmed order stays listed and all of them load (today only 100). Orders with no products left are marked "nothing left to deliver" and sorted to the bottom. They can still be picked, so extra items can be added with **Add Item**.

## Not in scope

- Adding service lines to a DR, or counting them as delivered.
- Changing line types on existing Sales Orders.
- Subtracting unfinished DR quantities from what is filled in.
- Contract entitlement cards, printed documents, stock handling.

## Approaches

| | Trade-off |
|---|---|
| **Work it out in the form (chosen)** | Small change on existing code. The warning uses the DR list loaded with the page, so a draft saved afterwards by someone else shows only after a refresh. |
| Server works it out per order | Always current and reusable, but more code and an extra sheet read on every selection. |

The first was chosen because the warning is advisory and does not block saving.

## How

- A pure function takes the order detail, the DR list and the current DR number, and returns the lines to fill, the skipped services and the unfinished-DR warnings. Test it first.
- The Sales Order list rows gain one field: whether any product is left to deliver. The DR page requests up to 1000 orders, the existing server maximum.
- The existing confirmation before replacing hand-entered lines stays.

## My calls (change any of these)

- "Unfinished" means draft or waiting for approval. Rejected DRs do not warn.
- If the DR list failed to load, items still fill in, without the warning.
- The deep link from a Sales Order (`?salesOrderId=`) shows the same notes.
