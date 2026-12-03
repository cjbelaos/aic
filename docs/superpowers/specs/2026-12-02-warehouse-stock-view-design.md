# Warehouse stock lookup

## Staff workflow

Open Stock on Hand to see which products have a recorded positive physical balance and where they are held. Start in **All warehouses** with **In stock** selected. Include a product when at least one warehouse has a counted on-hand quantity greater than zero, even if safety stock brings its available quantity to zero.

Selecting any individual warehouse defaults to **In stock** and applies that test to the selected warehouse alone. **All products** includes the full tracked catalog for stock counting and retains the selected warehouse. Both modes respect category and search filters. Apply filters before pagination, show the matching product count, and return to the first page when the warehouse or stock mode changes.

## Approaches

Chris chose a visible **In stock / All products** switch beside the warehouse selector. Staff can see and change the mode directly. A stock-status dropdown would take less room and require opening the menu to discover the choices.

## Proposed presentation

Show the selected warehouse's full name. Label its quantities **On hand** and **Available**, keeping the existing inventory calculations. Show **Not counted** when an opening count is missing and a numeric zero when a count confirms zero. Keep access to the existing count workflow. In All warehouses, keep the comparison columns and label the aggregate **Total across warehouses**. Show an unknown total when no warehouse has a count and identify partial totals when some warehouse counts are missing. In a single warehouse, omit the cross-warehouse total. On mobile, keep the warehouse, switch, and quantity labels accessible in the existing responsive layout.

If no products match, identify the active warehouse scope and offer **All products** when the stock filter is active. Preserve existing entry, export, and permission behavior.

## Acceptance examples

- AZI has 5 on hand and 0 available. The product appears under In stock for AZI and All warehouses.
- AZI has a counted zero and another warehouse has 8. The product appears under In stock for All warehouses and the other warehouse. It appears under All products for AZI with 0 on hand.
- A product has never been counted anywhere. All products shows it as Not counted. In stock excludes it.
- A product has 5 at one warehouse and a negative balance elsewhere. The positive warehouse qualifies it for All warehouses regardless of its summed balance.

## Delivery

After design approval, use Sol for implementation and Impeccable for an interface review. Verify the examples, warehouse switching, search, category filtering, pagination, and responsive presentation.
