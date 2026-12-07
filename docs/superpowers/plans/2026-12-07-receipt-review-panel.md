# Receipt Review Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a reviewer see a receipt's image next to its entered details (Supplier, TIN, Address, Reference No., document numbers) in a panel, on desktop and mobile, from the liquidation form, the list's items table, and the approval modal.

**Architecture:** A pure helper module (`receipt-review.ts`) turns either a form item or a stored item into one `ReviewReceipt` shape and resolves the image URL. One `ReceiptReviewPanel` component (built on `ui/sheet`: right sheet on desktop, bottom sheet on mobile via `useIsMobile`) renders it with Prev/Next, zoom and rotate. Three screens open the panel; no API or data changes.

**Tech Stack:** Next.js (this repo's version differs from stock; read the relevant guide in `node_modules/next/dist/docs/` before writing UI code), React, Tailwind, Radix `ui/sheet`, lucide-react. Tests are node scripts that transpile TS with `load()` from `scripts/liquidation-test-harness.cjs`.

**Spec:** `docs/superpowers/specs/2026-12-07-receipt-review-panel-design.md`

## Global Constraints

- Read-only panel; no edits, no new API routes, no sheet/column changes.
- Image loads through the existing `/api/images/drive/{fileId}` proxy; saved items only store `https://drive.google.com/file/d/{id}/view`, so the file ID is parsed from that link. The form's existing `receiptPreviewUrl` is used when present.
- Fallback when the image fails: an "Open in Google Drive" button (as in `src/components/receipt-preview-dialog.tsx`).
- A receipt with no image still opens the panel, with the notice "No receipt image attached" and its details.
- Approve, Request Change, Reject and Non-VAT confirmation behave exactly as before.
- No hover card in this version.

## Review Focus

- Drive link in a form other than `/file/d/{id}/view` (e.g. `...open?id={id}`, a trailing query string): resolve the ID, or fall back to the Drive button, never a broken image.
- Receipt whose file is a PDF: panel must not show a broken `<img>`; show the Drive button (or the PDF if it loads).
- Blank `supplierName`, `tin`, `address` or `refNo`: show an em dash, not empty space, so a missing entry is visible.
- Prev on the first receipt and Next on the last: buttons disabled, no wrap, no out-of-range index.
- Items list shrinks or changes (item deleted, list reloaded) while the panel is open: index is clamped, or the panel closes if empty.
- Opening the panel inside the approval dialog must leave Approve/Reject usable after it closes.

---

### Task 1: Receipt review helpers

**Files:**
- Create: `src/lib/receipt-review.ts`
- Create: `scripts/test-receipt-review.cjs`
- Modify: `package.json` (add `"test:receipt-review": "node scripts/test-receipt-review.cjs"` next to the other `test:` scripts)

**Interfaces:**
- Produces:
  - `type ReviewReceipt = { key: string; date: string; description: string; amount: number; supplierName: string; tin: string; address: string; refNo: string; numbers: { label: string; value: string }[]; driveUrl: string; imageSrc: string; isImage: boolean }`
  - `driveFileId(url: string | undefined): string` returns `""` when no ID can be found.
  - `toReviewReceipt(item: ReceiptItemInput | ReceiptItem, key: string): ReviewReceipt`
  - `clampIndex(index: number, length: number): number` returns `-1` when `length` is 0.

- [ ] **Step 1: Write the failing tests** in `scripts/test-receipt-review.cjs`, using `load('src/lib/receipt-review.ts')` like the other scripts. Assertions:
  - `driveFileId('https://drive.google.com/file/d/ABC_123-x/view?usp=drivesdk') === 'ABC_123-x'`
  - `driveFileId('https://drive.google.com/open?id=ABC_123-x') === 'ABC_123-x'`
  - `driveFileId('') === ''`, `driveFileId(undefined) === ''`, `driveFileId('https://example.com/a.png') === ''`
  - `toReviewReceipt` on an item with `receiptPreviewUrl: '/api/images/drive/Z'` gives `imageSrc === '/api/images/drive/Z'`; on a stored item with only the Drive link gives `imageSrc === '/api/images/drive/ABC'`; with no link gives `imageSrc === ''`.
  - `numbers` lists only filled SI, OR, DR, CR, BI, Check, CV values, labelled `SI`, `OR`, `DR`, `CR`, `BI`, `Check`, `CV`.
  - Blank `supplierName`/`tin`/`address`/`refNo` come back as `''` (the panel adds the dash).
  - `amount` is `grossAmount ?? amount ?? 0`.
  - `isImage` is `false` when `receiptIsImage === false`, otherwise `true`.
  - `clampIndex(5, 3) === 2`, `clampIndex(-1, 3) === 0`, `clampIndex(0, 0) === -1`.
- [ ] **Step 2: Run** `node scripts/test-receipt-review.cjs`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the four exports in `src/lib/receipt-review.ts` with the signatures above. Parse the ID with one regex covering `/file/d/{id}` and `?id={id}` (IDs are `[A-Za-z0-9_-]+`).
- [ ] **Step 4: Run** the script again. Expected: PASS.
- [ ] **Step 5: Commit** `feat: helpers for the receipt review panel`.

### Task 2: ReceiptReviewPanel component

**Files:**
- Create: `src/components/receipt-review-panel.tsx`

**Interfaces:**
- Consumes: `ReviewReceipt`, `clampIndex` from Task 1; `Sheet`, `SheetContent`, `SheetHeader`, `SheetTitle` from `@/components/ui/sheet`; `useIsMobile` from `@/hooks/use-mobile`.
- Produces: `export default function ReceiptReviewPanel(props: { receipts: ReviewReceipt[]; index: number | null; onIndexChange: (index: number) => void; onClose: () => void }): JSX.Element | null`. Open when `index !== null` and `receipts.length > 0`.

- [ ] **Step 1: Implement the panel.** Right sheet on desktop (about 28rem wide), bottom sheet at about 90vh on mobile. Layout: header "Receipt {n} of {total}" with Prev/Next buttons (disabled at the ends, no wrap); image area; details block below it. Details are labelled rows: Supplier Name, TIN, Address, Reference No., then each `numbers` entry, then Date, Description, Amount (₱, two decimals). Blank values render "—".
- [ ] **Step 2: Image behaviour.** Zoom in/out buttons (steps of 0.5, clamped 1 to 4) and a rotate-90° button, state reset when the receipt changes; the image area scrolls when zoomed. When `imageSrc` is empty show "No receipt image attached". When `isImage` is false or the `<img>` errors, show the "Open in Google Drive" button using `driveUrl` (hidden if `driveUrl` is empty). Mobile: the image area must allow native pinch-zoom (`touch-action: pan-x pan-y pinch-zoom`).
- [ ] **Step 3: Clamp** the index with `clampIndex` on every render so a shrinking list never points out of range; close via `onClose` when the list becomes empty.
- [ ] **Step 4: Verify** `npx tsc --noEmit` and `npx eslint src/components/receipt-review-panel.tsx` pass.
- [ ] **Step 5: Commit** `feat: receipt review panel component`.

### Task 3: Open the panel from the liquidation form

**Files:**
- Modify: `src/components/liquidation-form.tsx` (receipt table around lines 1756 to 1840)

**Interfaces:**
- Consumes: `toReviewReceipt`, `ReceiptReviewPanel`.

- [ ] **Step 1:** Add `const [reviewIndex, setReviewIndex] = useState<number | null>(null)` and `reviewReceipts = useMemo(() => sortedItems.map((item, i) => toReviewReceipt(item, String(i))), [sortedItems])` so Prev/Next follows the order shown in the table.
- [ ] **Step 2:** Make each table row clickable (`cursor-pointer`, `onClick` sets `reviewIndex` to the row's position in `sortedItems`; Enter/Space also work via `tabIndex={0}`). The Edit and Delete buttons must call `stopPropagation` so they don't open the panel.
- [ ] **Step 3:** Replace the thumbnail's `<a target="_blank">` with a button that opens the panel at that row; keep the thumbnail image and the PDF icon.
- [ ] **Step 4:** Render `<ReceiptReviewPanel receipts={reviewReceipts} index={reviewIndex} onIndexChange={setReviewIndex} onClose={() => setReviewIndex(null)} />` once near the existing preview modal.
- [ ] **Step 5: Verify** `npx tsc --noEmit` and eslint on the file pass; then run the app (`npm run dev`), add two receipt items, click a row, check Prev/Next, zoom, rotate, and that Edit/Delete still work without opening the panel. At 390px wide check that it opens as a bottom sheet.
- [ ] **Step 6: Commit** `feat: review receipts beside their details in the liquidation form`.

### Task 4: Open the panel from the list's items table

**Files:**
- Modify: `src/components/liquidation-list.tsx` (items dialog table around lines 800 to 895)

- [ ] **Step 1:** Add `reviewIndex` state and `reviewReceipts = (selectedLiquidation?.items ?? []).map((it) => toReviewReceipt(it, it.receiptItemId))`.
- [ ] **Step 2:** Make each row clickable (same pattern as Task 3); replace the "View" `<a>` with a button that opens the panel at that row; keep "—" when there is no image, but the row still opens the panel so the missing image is visible.
- [ ] **Step 3:** Render the panel once inside the component. Because the table sits inside a `Dialog`, confirm the sheet opens above it and the dialog is still usable after closing.
- [ ] **Step 4: Verify** `npx tsc --noEmit`, eslint, and a manual check with a stored liquidation (saved receipts load through the Drive-ID proxy path, not `receiptPreviewUrl`).
- [ ] **Step 5: Commit** `feat: review receipts from the liquidation list`.

### Task 5: Open the panel from the approval modal

**Files:**
- Modify: `src/components/liquidation-preview-modal.tsx` (action area around lines 206 to 250)
- Modify: `src/components/liquidation-non-vat-review.tsx` (the "View receipt" link at line 103; add one optional prop to `NonVatReviewProps`)

**Interfaces:**
- Produces: `NonVatReviewProps` gains `onViewReceipt?: (receiptItemId: string) => void`. When present, "View receipt" is a button calling it; otherwise the existing link stays.

- [ ] **Step 1:** In `LiquidationPreviewModal`, when `approvalActions` exists, build `reviewReceipts` from `approvalActions.nonVat.receipts` (stored items, same order as the list) and add `reviewIndex` state.
- [ ] **Step 2:** Add a "Check receipts ({n})" button next to Print/Share (shown only with `approvalActions`) that opens the panel at 0. Pass `onViewReceipt` to `NonVatReview` so the Non-VAT "View receipt" opens the panel at that receipt's index.
- [ ] **Step 3:** Render the panel inside the modal. After closing it, Approve, Request Change and Reject must still be clickable and the comment box must keep its text.
- [ ] **Step 4: Verify** `npx tsc --noEmit`, eslint, and run `node scripts/test-liquidation-non-vat.cjs` and `node scripts/test-liquidation-returns.cjs`; both must pass. Manually, open a liquidation as an approver, use "Check receipts", step through, close, and approve.
- [ ] **Step 5: Commit** `feat: check receipts from the approval modal`.

### Task 6: Final check

- [ ] **Step 1:** Run `node scripts/test-receipt-review.cjs`, the liquidation test scripts in `scripts/` (`test-liquidation-*.cjs`), `npx tsc --noEmit` and `npm run lint`. All pass.
- [ ] **Step 2:** On a phone-width viewport, walk the three entry points once, including a receipt with no image and a PDF receipt.
- [ ] **Step 3:** Refresh `C:\Users\chris\KOS\02 - Projects\Active\AIC\handoff.md` (replace, don't append) with this feature's state.
