# Receipt Review Panel (design)

## Intent
A reviewer of an Expense Liquidation must check, receipt by receipt, that Supplier Name, TIN, Address and Reference No. were entered correctly and that the receipt photo is readable. Today the receipt only opens in a new browser tab, so the reviewer keeps two tabs open to cross-check. Goal: see the receipt and its entered details together, on desktop and on mobile, without leaving the screen.

## Goals
- One panel shows the receipt image (zoomable) beside or above the entered details: Supplier Name, TIN, Address, Reference No. (plus the SI/OR/DR/CR/BI numbers, date, description and amount, which the reviewer needs to match).
- Prev/Next moves through the liquidation's receipts without closing the panel.
- Works on a phone (bottom sheet) and on desktop (side sheet).
- Available in: the liquidation form's receipt table, the list's "view items" table, and the approval (preview) modal, including the Non-VAT "View receipt" link.

## Non-goals
- No editing from the panel; it is read-only.
- No change to stored data, sheets or API routes.
- No hover card in this version. It can be added later as a quick peek on top of the same panel.

## Anti-goals
- A reviewer must not need a second tab to check a receipt.
- Must not break Approve, Request Change or Reject, or the Non-VAT one-by-one confirmation.

## Approaches considered
- A. Hover card on desktop plus full-screen dialog on mobile: two behaviours, and a hover card is poor for zooming.
- B. Tap/click a row to open a review panel with Prev/Next. **Chosen.** One behaviour on every device, suited to checking receipts in sequence.
- C. Tap-only dialog extending the existing receipt preview dialog: smallest, but close and reopen for every receipt.

## Design
- New component `ReceiptReviewPanel`, built on the existing `ui/sheet` (side sheet on desktop, bottom sheet on mobile). Props: the list of receipts, the open index, open/close.
- Image source: stored items only carry the Drive viewer link (`https://drive.google.com/file/d/{id}/view`). The panel takes the file ID from that link and loads `/api/images/drive/{id}` (the existing authenticated proxy, which also returns the right content type). Where the form already holds a preview URL, use it. If the proxy fails, fall back to an "Open in Google Drive" button, as `receipt-preview-dialog.tsx` already does.
- Zoom: pinch on mobile, wheel or buttons on desktop, plus a rotate button (photos are often sideways). PDFs show in the browser's PDF viewer if it loads, otherwise the Drive button.
- Entry points: the form's table row (and the Receipt thumbnail, replacing the new-tab link), the list's "view items" table row (replacing "View"), the approval modal (a "Check receipts" button that opens the panel at receipt 1, and the Non-VAT "View receipt" link opening at that receipt).
- Receipts with no image still open the panel, with a "No receipt image attached" notice and the details, so a missing image is visible to the reviewer.

## Constraints
- Next.js in this repo differs from standard; the builder must read the relevant guide in `node_modules/next/dist/docs/` first.
- The approval modal is already a dialog; the panel layers over it and must not trap focus in a way that blocks Approve/Reject afterwards.
- Existing tests in `scripts/` for liquidation behaviour must still pass.

## Left to the builder
- Exact panel sizes, zoom limits and layout of the details block.
- Whether the "Check receipts" button shows a count of receipts with a missing image.
