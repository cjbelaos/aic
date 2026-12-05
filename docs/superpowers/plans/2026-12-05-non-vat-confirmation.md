# Non-VAT Confirmation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Technicians give a reason for Non-VAT receipts, and a liquidation cannot be approved until a manager or above has confirmed each one and no required input is empty.

**Architecture:** Three columns appended to `ReceiptItems`. Completeness and confirmer rules are pure functions in `src/lib/`, enforced by the Sheets writers and `/api/liquidations`; the approval dialog shows per-receipt decisions.

**Tech Stack:** Next.js 16, React, TypeScript, googleapis, Node `assert` scripts with `scripts/liquidation-test-harness.cjs`.

**Spec:** `docs/superpowers/specs/2026-12-05-non-vat-confirmation-design.md`

## Global Constraints

- Read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code.
- New last columns only: `AI` `NonVatReason`, `AJ` `NonVatConfirmedBy`, `AK` `NonVatConfirmedAt`. Never move columns.
- Reasons, exact text: `Supplier is not VAT-registered`, `No official receipt (fare, tip and similar)`, `Other: <typed text>`; Edit references stores `Corrected by Admin/CFO`.
- Confirmers: position `Manager`, `General Manager`/`GM`, `CFO`, `COO`, `CEO` (and long forms), or Super Admin; they must also be able to approve that liquidation; never their own receipts unless Super Admin.
- One decision at a time; no "Confirm all".
- Confirmation values come only from the server.
- Local dev uses the **live** spreadsheet. No `--apply` and no saved test data without the user's agreement. Task 4 must be applied before this code runs against the live sheet, or is merged or pushed.
- Branch `feat/non-vat-confirmation` from `main`. Leave unrelated untracked files alone.

## Review Focus

1. An approver confirming 25 receipts quickly: each confirm costs at most two receipt reads, the list is not refetched, and a Sheets quota error shows a message and leaves that receipt unconfirmed (Task 3, Task 6).
2. Rows shift between read and write: nothing is written (Task 3).
3. Resubmission after a send-back: unchanged confirmed receipts keep their confirmation, changed ones lose it (Task 1).
4. Confirming a VAT receipt, another liquidation's receipt, or on a non-SUBMITTED liquidation is rejected (Task 3).
5. Old code or a manual edit leaves `AI:AK` blank: the receipt counts as unconfirmed, never as confirmed (Task 2).

---

### Task 1: Reason, columns and carried confirmation

**Files:** Modify `src/types/liquidation.ts`, `src/lib/liquidation-validation.ts`, `src/lib/liquidationSheets.ts`; test: create `scripts/test-liquidation-non-vat.cjs`, update fixtures in existing liquidation tests.

**Interfaces:**
- Produces: `nonVatReason?: string` on `ReceiptItem` and `ReceiptItemInput`; `nonVatConfirmedBy?`, `nonVatConfirmedAt?` on `ReceiptItem`; `NON_VAT_REASONS: readonly [string, string]`; `getNonVatReasonError(items: ReceiptItemInput[]): string | null` (`Receipt item N: Choose why this receipt is Non-VAT.`; a bare `Other:` is empty); range `ReceiptItems!A2:AK`, append `A:AK`, 37 cells.

- [ ] **Step 1: Write failing tests:** a new Non-VAT receipt without a reason throws that message; with a preset or `Other: roadside vendor` saves; `Other:` alone throws; a VAT receipt stores a blank reason; `add-item` and `replace` ignore client `nonVatConfirmedBy/At`; `replace` with an unchanged confirmed receipt writes its stored AJ/AK; changing its amount, reason or number writes blanks; duplicating it confirms only one copy.
- [ ] **Step 2:** Run `node scripts/test-liquidation-non-vat.cjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Check the reason in `validateItems` for changed receipts only; fingerprint includes `AI`, excludes `AG`, `AJ`, `AK`; `replaceReceiptItems` copies confirmation from the matching stored row, consuming each match once.
- [ ] **Step 4:** Run all `scripts/test-liquidation-*` tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: record why a receipt is non-VAT`.

### Task 2: Submit and approve gates

**Files:** Modify `src/lib/liquidation-validation.ts`, `src/lib/liquidationSheets.ts` (`updateLiquidationStatus`, `updateLiquidationApproval`); test: `scripts/test-liquidation-non-vat.cjs`.

**Interfaces:**
- Produces: `getIncompleteReceiptError(items): string | null` (vendor, VAT reference, reference-or-tick, reason, in that order, over **all** items); `isNonVatConfirmed(item): boolean` (both AJ and AK non-blank); `getApprovalBlockError(items): string | null` (incompleteness, else `Receipt item N: Non-VAT has not been confirmed by a manager.`).

- [ ] **Step 1: Write failing tests:** submit is rejected for an unchanged legacy receipt without number/tick or reason; a complete unconfirmed Non-VAT receipt can be submitted; a requester with `requiresApproval === false` and an unconfirmed Non-VAT receipt is not auto-approved and is assigned the configured approver (error if none); `approve` is rejected while unconfirmed, incomplete, or with only one of AJ/AK; all VAT-complete or confirmed approves; `request_change` and `reject` are never blocked.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement**, reading receipts uncached before any status write.
- [ ] **Step 4:** Run all liquidation tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: block approval until non-VAT receipts are confirmed`.

### Task 3: Confirm and send back, server side

**Files:** Create `src/lib/liquidation-non-vat.ts`; modify `src/lib/liquidationSheets.ts`, `src/app/api/liquidations/route.ts`, `src/lib/liquidation-return-access.ts`, `src/lib/liquidation-reference-edit.ts`, `src/lib/services/liquidation.service.ts`, `src/types/liquidation.ts`; test: `scripts/test-liquidation-non-vat.cjs`, `scripts/test-liquidation-reference-edit.cjs`.

**Interfaces:**
- Consumes: `getIncompleteReceiptError`
- Produces: `canConfirmNonVat(input: { positionTitle: string; superAdmin: boolean; userId: string; ownerId: string }): boolean`; `Liquidation.canConfirmNonVat?: boolean`; `confirmNonVatReceipt(liquidationId, receiptItemId, userId): Promise<{ confirmedBy: string; confirmedAt: string }>`; `sendBackNonVatReceipt(liquidationId, receiptItemId, comment, userId): Promise<void>`; route actions `confirm-non-vat`, `send-back-non-vat`; `liquidationService.confirmNonVat(liquidationId, receiptItemId)`, `.sendBackNonVat(liquidationId, receiptItemId, comment)`.

- [ ] **Step 1: Write failing tests:** the confirmer table (Manager, GM, CFO, COO, CEO true; Supervisor, Staff, Technician false; own receipt false unless Super Admin); confirm writes only `AJ<row>:AK<row>` with `RAW`, with one receipt read plus one `A2:A` re-read, after a blank row; rejects VAT, incomplete, foreign and non-SUBMITTED receipts and shifted rows with nothing written; send back needs a non-blank comment and sets `REQUESTED_FOR_CHANGE` with comment `Sent back: <date> <description> (₱<gross>) - <comment>`; Edit references switching VAT off writes `AI:AK` = `Corrected by Admin/CFO`, editor, time; switching on writes blanks.
- [ ] **Step 2:** Run both tests. Expected: FAIL.
- [ ] **Step 3: Implement.** Move the approver check in the `approve` route branch into one function and use it for the two new actions, which return 403 unless the caller can both approve and confirm.
- [ ] **Step 4:** Run all liquidation tests and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: let managers confirm or send back non-VAT receipts`.

### Task 4: Column migration

**Files:** Modify `scripts/migrate-receipt-fti-columns.mjs`, `scripts/test-receipt-fti-columns.mjs`, `scripts/setup-receipt-accounting-tab.mjs` only if its test depends on the changed constants.

**Interfaces:** Produces: `planFtiColumns` also returns headers for `AI1:AK1`; `--apply` grows the grid to 37 columns.

- [ ] **Step 1: Write failing tests:** a sheet with AG/AH present yields exactly the three new headers; a foreign header in `AI1` throws; no values are ever planned for `AI:AK`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the test, then the read-only preview. Expected: 3 headers; any `AG` changes only for receipts saved by older code.
- [ ] **Step 5:** Commit `feat: add non-VAT confirmation columns`.

### Task 5: Reason on the receipt form

**Files:** Modify `src/components/liquidation-form.tsx`.

**Interfaces:** Consumes `NON_VAT_REASONS`, `getNonVatReasonError`.

- [ ] **Step 1: Implement.** When Non-VAT is selected, show a required "Why is this Non-VAT?" select with the two presets and "Other"; "Other" shows a required text input and stores `Other: <text>`. Restore on edit, clear on reset and on VAT. Block add/update with the validator's message. Show the approver's send-back comment where the form already shows requested changes.
- [ ] **Step 2:** `npx tsc --noEmit`, all liquidation tests, `npm run build`. Expected: PASS.
- [ ] **Step 3:** Commit `feat: ask why a receipt is non-VAT`.

### Task 6: Approval dialog

**Files:** Modify `src/components/liquidation-preview-modal.tsx`, `src/components/liquidation-list.tsx`; create `src/components/liquidation-non-vat-review.tsx`.

**Interfaces:**
- Consumes: Task 2 and 3 functions.
- Produces: `NonVatReview({ receipts, canConfirm, onChanged, onSentBack }: { receipts: ReceiptItem[]; canConfirm: boolean; onChanged(receiptItemId: string, by: string, at: string): void; onSentBack(): void })`, rendered by the modal in place of the "Check these receipts" list.

- [ ] **Step 1: Implement.** Rows: date, description, supplier, gross, reason or red "No reason given", number or red "No number", "View receipt"/"No image", then "Confirmed" or **Confirm** / **Send back** (comment required). Incomplete rows offer only Send back and say what is missing. Header counts confirmed of total. Incomplete VAT receipts are listed in red above. Disable **Approve** while `getApprovalBlockError` returns a message and show it. Without `canConfirm`, say a manager or above must confirm. Update local state after a confirm without refetching; disable only the busy row; show server errors.
- [ ] **Step 2:** `npx tsc --noEmit`, `npx eslint` on the new file, `npm run build`. Expected: no new errors.
- [ ] **Step 3:** Commit `feat: confirm non-VAT receipts during approval`.

### Task 7: Rollout

- [ ] **Step 1:** Run every `scripts/test-*` file, `npm run build`. Expected: only the known failure `test-document-handover-commit.cjs`.
- [ ] **Step 2:** With the user's agreement: Task 4 preview, then `--apply`. Expected: 0 remaining.
- [ ] **Step 3:** Browser check with the user's agreement before saving real data.
- [ ] **Step 4:** User chooses merge/push; after deployment run the preview again.
- [ ] **Step 5:** Refresh `C:\Users\chris\KOS\02 - Projects\Active\AIC\handoff.md`.
