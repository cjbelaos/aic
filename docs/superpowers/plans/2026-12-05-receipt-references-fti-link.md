# Receipt References and FTI Link Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Link receipts to their FTI ControlNo, let Admin/CFO fix references and VAT on approved liquidations, stop technicians skipping VAT and numbers, and give accounting a copy-ready sheet tab.

**Architecture:** Two columns appended to `ReceiptItems` (`AG`, `AH`). Rules live in pure functions under `src/lib/`, called by the existing Sheets writers and the `/api/liquidations` route. One new dialog, one form change, one approval panel, two preview-first scripts.

**Tech Stack:** Next.js 16, React, TypeScript, googleapis, Node `assert` test scripts using the `load()` transpile harness in `scripts/test-liquidation-receipt-edits.cjs`.

**Spec:** `docs/superpowers/specs/2026-12-05-receipt-references-fti-link-design.md`

## Global Constraints

- Read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code.
- Never move or insert `ReceiptItems` columns. New: `AG` = `FTIControlNo`, `AH` = `NoReceiptNumber` (`TRUE` or blank).
- "BI" is a label only; storage stays `BSNumber` / `BSDate`.
- VAT = `Math.round((gross / 1.12) * 0.12 * 100) / 100`; net `Amount` = `max(0, round2(gross - vat - ewt))`.
- "Edit references": Admin (`isAdminUser`) and CFO (`getReturnAccess(session).isCfo`) only, `APPROVED` liquidations only.
- Local dev uses the **live** spreadsheet. No `--apply` script, and no saving test data, without the user's agreement at that step. Task 3 must be applied before the new code runs against the live sheet.
- Work on a new branch `feat/receipt-references` from `main` (the liquidation files match `main` as of 2026-12-05); leave unrelated untracked files alone.

## Review Focus

1. Number or TIN with leading zeros (`000123`) typed anywhere: stored and read back unchanged (Task 1).
2. Existing SAVED / REQUESTED_FOR_CHANGE liquidations holding receipts without numbers: unchanged receipts still save and submit (Task 2).
3. Legacy receipt with no `grossAmount` (114 live rows): toggling VAT derives gross as `amount + vat + ewt` and saves it, so the printed total (`grossAmount ?? amount`) is unchanged; leaving the toggle alone changes no money value (Task 5).
4. A blank row in the middle of `ReceiptItems`: in-place edits hit the row whose column A matches the ReceiptItemId (Task 5).
5. Re-running the column migration, or running it after the old deployed code rewrote rows: only wrong or blank cells change; a foreign header in `AG1`/`AH1` aborts (Task 3).

---

### Task 1: Persist the two new columns

**Files:**
- Modify: `src/types/liquidation.ts`, `src/lib/liquidationSheets.ts`
- Test: create `scripts/test-liquidation-receipt-columns.cjs`

**Interfaces:**
- Produces: `ReceiptItem.ftiControlNo?: string`; `noReceiptNumber?: boolean` on both `ReceiptItem` and `ReceiptItemInput`; `RANGE_RECEIPT_ITEMS = "ReceiptItems!A2:AH"`; `mapReceiptItemToRow` returns 34 cells.

- [ ] **Step 1: Write the failing test.** Load `liquidationSheets.ts` with a fake `@/lib/googleSheets` that serves in-memory rows and records `append` / `update` / `batchUpdate` calls. Assert:
  - `mapReceiptItemToRow({...item, ftiControlNo: 'CTRL-1', noReceiptNumber: true}).slice(32)` deep-equals `["CTRL-1", "TRUE"]`.
  - `addReceiptItems` on a liquidation with ControlNo `CTRL-1` appends to `ReceiptItems!A:AH` with cell 32 = `CTRL-1`; on an "Other" liquidation cell 32 = `""`. `replaceReceiptItems` does the same.
  - `updateLiquidationControlNo(id, 'CTRL-2', owner)` writes `CTRL-2` to `AG<row>` for each of that liquidation's receipts and no others; with `''` it writes blanks.
  - A row with `siNumber: '000123'` and `tin: '000-111'` is written with a leading apostrophe (`'000123`, `'000-111`); blanks stay `""`.
- [ ] **Step 2:** Run `node scripts/test-liquidation-receipt-columns.cjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Read columns 32 and 33; widen both append ranges; take `ftiControlNo` from the parent liquidation, never from client input; apostrophe-prefix SI, DR, CR, BS, OR, Ref, TIN, Check and CV cells in `mapReceiptItemToRow`; in `updateLiquidationControlNo` find receipt rows with an unfiltered `values.get` of `RANGE_RECEIPT_ITEMS` (index + 2, as `replaceReceiptItems` does; `getAllReceiptItemsRaw` drops rows and must not be used for row numbers) and write `AG` with one `values.batchUpdate`, then invalidate the cache.
- [ ] **Step 4:** Run the new test and `node scripts/test-liquidation-receipt-edits.cjs`. Expected: both PASS.
- [ ] **Step 5:** Commit `feat: link receipts to FTI control numbers`.

### Task 2: Reference required unless "no number"

**Files:**
- Modify: `src/lib/liquidation-validation.ts`, `src/lib/liquidationSheets.ts` (`validateItems`)
- Test: `scripts/test-liquidation-receipt-edits.cjs`

**Interfaces:**
- Produces: `getReferenceRequiredError(items: ReceiptItemInput[]): string | null`, message `Receipt item N: Enter a reference number (SI, OR, DR, CR, BI, Check No, CV No, or Ref No) or tick "Receipt has no number".`; VAT with the tick returns `Receipt item N: A VAT receipt needs a reference number.`

- [ ] **Step 1: Write failing assertions:** new non-VAT receipt with no number and no tick throws `/reference number/`; with `noReceiptNumber: true` saves; VAT + tick + no number throws; a receipt with a number and the tick saves with `noReceiptNumber` falsy; stored legacy receipts without numbers pass unchanged; changing only `noReceiptNumber` counts as a change; a stored legacy item with `ftiControlNo: 'CTRL-1'` sent back with `'CTRL-2'` or without it still counts as unchanged. Add `noReceiptNumber: true` to the existing `valid` fixture and to the `cleared` date-sync case.
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3: Implement.** In `validateItems` run it after the vendor and VAT-reference checks, only for changed receipts; include column `AH` in the fingerprint and keep `AG` out of it. Do **not** add it to the submit check in `updateLiquidationStatus`.
- [ ] **Step 4:** Run `test-liquidation-receipt-edits.cjs`, `test-liquidation-receipt-columns.cjs`, `test-liquidation-vat-references.mjs`, `test-liquidation-input-editing.cjs`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: require a receipt number or an explicit no-number tick`.

### Task 3: Column migration and backfill script

**Files:**
- Create: `scripts/migrate-receipt-fti-columns.mjs`, `scripts/test-receipt-fti-columns.mjs`
- Follow: `scripts/backfill-receipt-reference-dates.mjs` (credentials, preview, `--apply`, verify)

**Interfaces:**
- Produces: `planFtiColumns(receiptValues: string[][], liquidationValues: string[][]): { headers: {range, value}[], changes: {range, receiptItemId, value}[] }`

- [ ] **Step 1: Write failing tests:** missing headers yield `ReceiptItems!AG1` = `FTIControlNo` and `AH1` = `NoReceiptNumber`; an FTI receipt gets its parent's ControlNo; "Other" stays blank; a stale value is corrected; a correct sheet yields no changes; a blank row keeps later row numbers right; another header in `AG1` throws.
- [ ] **Step 2:** Run `node scripts/test-receipt-fti-columns.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Preview writes `tmp/receipt-fti-columns.json` and writes nothing to the sheet. `--apply` appends grid columns if fewer than 34, re-plans, refuses if it differs from the preview, writes `RAW`, re-reads and reports remaining changes (0).
- [ ] **Step 4:** Run the test. Expected: PASS. Run the preview with `node --env-file=.env.local scripts/migrate-receipt-fti-columns.mjs`; expect about 633 receipt changes.
- [ ] **Step 5:** Commit `feat: add receipt FTI column migration`.

### Task 4: Forced VAT choice on the receipt form

**Files:**
- Modify: `src/components/liquidation-form.tsx` (VAT trigger block, document references block, `resetDraft`, add and edit handlers)
- Test: create `scripts/test-liquidation-vat-choice.cjs`
- Modify: `src/lib/liquidation-validation.ts`

**Interfaces:**
- Consumes: `getReferenceRequiredError`
- Produces: `type VatChoice = "" | "VAT" | "NON_VAT"`; `initialVatChoice(item?: ReceiptItemInput): VatChoice` (`"VAT"` when `vat > 0`, otherwise `""`); `getVatChoiceError(choice: VatChoice): string | null` returning `Choose VAT or Non-VAT for this receipt.`

- [ ] **Step 1: Write failing tests** for both functions, including an existing non-VAT receipt giving `""`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement.** Replace the `draftApplyVat` toggle with two buttons, "VAT 12%" and "Non-VAT", neither preselected; keep the derived VAT/net display. Add a "Receipt has no number" checkbox in Document References, disabled and cleared when VAT is chosen or a number is typed. On add/update check choice, vendor, VAT reference, then reference-required, using the existing toast pattern. Include `noReceiptNumber` in the built item.
- [ ] **Step 4:** Run the new test and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: require a VAT choice on liquidation receipts`.

### Task 5: Edit references, server side

**Files:**
- Create: `src/lib/liquidation-reference-edit.ts`, `scripts/test-liquidation-reference-edit.cjs`
- Modify: `src/lib/liquidationSheets.ts`, `src/app/api/liquidations/route.ts`, `src/lib/liquidation-return-access.ts`, `src/types/liquidation.ts`, `src/lib/services/liquidation.service.ts`

**Interfaces:**
- Produces:
  - `interface ReferenceEdit { receiptItemId: string; date: string; siNumber: string; bsNumber: string; orNumber: string; drNumber: string; crNumber: string; refNo: string; checkNo: string; cvNo: string; tin: string; supplierName: string; address: string; vatApplied: boolean }`
  - `parseReferenceEdits(input: unknown): ReferenceEdit[]` (throws on empty list, unknown key, duplicate id, or date not `YYYY-MM-DD`)
  - `applyReferenceEdit(item: ReceiptItem, edit: ReferenceEdit): ReceiptItem`
  - `canEditReferences(liquidation: Liquidation, access: {isAdmin: boolean; isCfo: boolean}): boolean`; `Liquidation.canEditReferences?: boolean`, set by `withReturnAccess`
  - `updateReceiptReferences(liquidationId: string, edits: ReferenceEdit[], updatedBy: string): Promise<ReceiptItem[]>`
  - route action `edit-references` with `{ liquidationId, edits }`; `liquidationService.editReferences(liquidationId, edits)`

- [ ] **Step 1: Write failing tests:**
  - Changing date to `2026-11-12` with an SI number sets `siDate` to it; BI sets `bsDate`; removing a number clears its date; Ref/Check/CV set `othersDate`.
  - `amount`, `grossAmount` 1120, VAT off to on: `vat` 120, `amount` 1000 (EWT 0); on to off: `vat` undefined, `amount` 1120; toggle unchanged keeps stored `vat` and `amount`.
  - Legacy item without `grossAmount`, amount 112, toggled on: `grossAmount` 112, `vat` 12, `amount` 100. Toggle unchanged: `grossAmount` stays undefined.
  - VAT without TIN throws `/TIN/`; VAT without number throws `/reference number/`. Adding a number clears `noReceiptNumber`.
  - `parseReferenceEdits` rejects `grossAmount`, `ewt`, `description`, `category`.
  - `canEditReferences`: true for Admin and CFO on APPROVED; false for owner, approver, and non-APPROVED.
  - `updateReceiptReferences` with a blank row above the target writes the correct row, in one `values.batchUpdate`, using `valueInputOption: "USER_ENTERED"`, touching only columns C, F, H:X, Z (only when a blank gross was derived), AA, AE:AF, AH; text cells are apostrophe-prefixed; CreatedBy/CreatedAt and Liquidations are not written; an id from another liquidation throws and nothing is written; if column A no longer matches on the final re-read (rows shifted), it throws and nothing is written.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement.** Reuse `withReceiptReferenceDates`; uppercase and trim text as `validateItems` does. Validate every edit before writing. Take row numbers from an unfiltered `values.get`, and re-read column A for the target rows immediately before the single `values.batchUpdate`; `RAW` is not allowed (it would store the apostrophe and text dates). The route returns 403 unless Admin or CFO, 400 for validation or status errors.
- [ ] **Step 4:** Run the test, `test-liquidation-returns.cjs`, `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: let admin and CFO edit approved receipt references`.

### Task 6: "Edit references" dialog

**Files:**
- Create: `src/components/liquidation-reference-dialog.tsx`
- Modify: `src/components/liquidation-list.tsx` (actions column)

**Interfaces:**
- Consumes: `ReferenceEdit`, `liquidationService.editReferences`, `liquidation.canEditReferences`
- Produces: `LiquidationReferenceDialog({ liquidation, onClose, onSaved }: { liquidation: LiquidationFull; onClose(): void; onSaved(): void })`

- [ ] **Step 1: Implement** following `LiquidationReturnDialog`. One card per receipt: read-only description, category, gross, net and image link; editable Date, SI No, BI No, OR No, DR No, CR No, Ref No, Check No, CV No, TIN, Supplier Name, Address, VAT switch with the computed amount. Send only changed receipts; disable Save when none changed or while saving; keep the dialog open and show the server message on failure. Add an "Edit references" button shown when `canEditReferences`; refresh the list after saving.
- [ ] **Step 2:** Run `npx tsc --noEmit`, `npx eslint` on the two files, `npm run build`. Expected: no new errors.
- [ ] **Step 3:** Commit `feat: add edit references dialog`.

### Task 7: Approver check

**Files:**
- Modify: `src/lib/liquidation-validation.ts`, `src/components/liquidation-preview-modal.tsx`
- Test: `scripts/test-liquidation-vat-choice.cjs`

**Interfaces:**
- Produces: `getReceiptReviewFlags(item: ReceiptItemInput): Array<"Non-VAT" | "No number">`

- [ ] **Step 1: Write failing tests:** VAT with number gives `[]`; non-VAT with number `["Non-VAT"]`; non-VAT without number both.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement.** When `approvalActions` is present, show a "Check these receipts" list above the actions: date, description, supplier, gross, flags, and a "View receipt" link (or "No image"). Not part of the printed document.
- [ ] **Step 4:** Run the test and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: flag receipts for approvers`.

### Task 8: Accounting tab script

**Files:**
- Create: `scripts/setup-receipt-accounting-tab.mjs`, `scripts/test-receipt-accounting-tab.mjs`

**Interfaces:**
- Consumes: columns from Task 3
- Produces: `buildAccountingTab(): { title: "ReceiptItems_Accounting", headers: string[], formula: string }`

- [ ] **Step 1: Write the failing test:** headers equal, in order: `FTI ControlNo, Date - SI, SI Number, Date - BI, BI No, Date - OR, OR No., Date - Others, Ref No., TIN, Supplier Name, ADDRESS, Check No., CV No., Particulars, Gross Amount, VAT, EWT, REMARKS, Date - DR, DR No., Date - CR, CR No.`; the formula's source column order is `AG, I, H, O, N, Q, P, R, S, T, U, V, W, X, Y, Z, AA, AB, blank, K, J, M, L`; it filters to parent status `APPROVED`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement.** Headers in row 1; one formula in `A2` (`LET` + `FILTER` over `ReceiptItems!A2:AH`, status via `XLOOKUP` on `Liquidations!A:E`, columns joined with `HSTACK`/`CHOOSECOLS`). Date columns formatted `yyyy-mm-dd`, money columns `#,##0.00`, header frozen, warning-only protection on the sheet. Preview by default; `--apply` aborts if the tab exists. After apply, verify no cell is an error and the row count equals the number of receipts under approved liquidations.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Commit `feat: add receipt accounting tab setup`.

### Task 9: Rollout and verification

- [ ] **Step 1:** Run all liquidation and receipt test scripts, `npx tsc --noEmit`, `npm run build`. Expected: PASS.
- [ ] **Step 2:** Show the user the Task 3 preview; on agreement run `--apply`. Expected: 0 remaining changes.
- [ ] **Step 3:** On agreement, run the Task 8 script with `--apply`. Spot-check rows for `CTRL-20261106084119` and `CTRL-20261115211744`.
- [ ] **Step 4:** Browser check: receipt form choice and tick, approver list, and the dialog on one approved liquidation. Save real data only with the user's agreement.
- [ ] **Step 5:** After the user deploys, run the Task 3 preview again (old deployed code leaves `AG` blank on rows it rewrote) and apply with agreement.
- [ ] **Step 6:** Refresh `C:\Users\chris\KOS\02 - Projects\Active\AIC\handoff.md`.
