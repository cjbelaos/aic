# Receipt references and FTI link

Status: approved 2026-12-05

## Why

Accounting copies receipt data from the `ReceiptItems` sheet into an Excel file, using the physical receipts
technicians submit for their FTI. Receipts need to be traceable to the FTI ControlNo, and accounting needs
to enter reference numbers that were not typed in, including on approved liquidations.

VAT is off by default on the receipt form, and leaving it off also skips the TIN and reference requirement.
Technicians have used this to avoid typing numbers (example: CTRL-20261106084119, where none of the 9 PETRON
fuel receipts has VAT). Only 38 of 94 `PETRON` receipts have VAT.

## Current state (checked 2026-12-05, 1,414 receipt rows)

- Every saved SI, OR and Ref number has its date. No DR, CR, BS, Check or CV numbers exist.
- `withReceiptReferenceDates` fills each reference date from the receipt Date on add and edit.
- Approved liquidations cannot be edited.
- 633 rows belong to a liquidation with an FTI ControlNo; 781 belong to "Other" liquidations.

## 1. `FTIControlNo` column

- New last column `AG` of `ReceiptItems`. Existing columns do not move; the app reads them by position.
- Value is the parent `Liquidations.ControlNo` (same value as `FTIRequests.ControlNo`). Blank for "Other".
- Written on add and edit; updated when a liquidation is linked to a different FTI or unlinked.
- One-time backfill: preview first, apply only after the preview is approved.

## 2. "Edit references" screen

- Opens from an **approved** liquidation in the Expense Liquidations list.
- Editable per receipt: Date, SI, BI, OR, DR, CR numbers, Ref No, Check No, CV No, TIN, Supplier Name, Address.
- "BI" is the label here for the existing `BSNumber` / `BSDate` columns.
- VAT can be switched on or off. When on, VAT = Gross / 1.12 x 0.12, rounded to centavos. The net `Amount`
  is recalculated as Gross - VAT - EWT, as on the receipt form, so reports that read `Amount` reflect it.
  Gross, EWT, liquidation totals and cash return do not change. Where an old receipt has a blank gross
  amount, switching VAT saves the derived gross (amount + VAT + EWT) so its printed total stays the same.
- Locked: description, category, gross amount, EWT, receipt image, status, totals.
  No adding or deleting receipts.
- Reference dates follow the (possibly corrected) receipt Date. Removing a number clears its date.
- A receipt with VAT needs a TIN and at least one reference number.
- Saves update the existing rows in place (matched by ReceiptItemId), keep CreatedBy/CreatedAt, and set
  UpdatedBy/UpdatedAt. Reference numbers and TIN are stored as text so leading zeros survive.
- The server enforces access, the approved status and the locked fields.

## 3. Preventing skipped VAT (technician side)

- **Forced VAT choice:** the receipt form requires "VAT" or "Non-VAT", with nothing preselected.
- **Reference on every receipt:** at least one of SI, OR, DR, CR, BI, Check No, CV No or Ref No is required,
  unless "Receipt has no number" is ticked. A VAT receipt cannot use the tick and still needs a TIN.
- The tick is saved in a new column `AH` `NoReceiptNumber` of `ReceiptItems`.
- Rules apply to new and changed receipts, enforced on the server too. Unchanged existing receipts are not
  blocked. Editing an existing receipt without VAT asks for the choice again.
- **Approver check:** the approval view highlights Non-VAT receipts and "no number" receipts and gives access
  to each receipt image, so the approver can request a change.
- Not included: supplier-based VAT warnings (supplier names are typed inconsistently).

## 4. Access and blank dates

- "Edit references" is available to Admin and CFO only.
- A receipt with no number at all gets its receipt date as SI date ("Date - SI"); other reference dates stay blank.
  (Changed 2026-12-05; earlier all reference dates stayed blank.)

## 5. Accounting tab

- A new tab `ReceiptItems_Accounting` in the same database spreadsheet, filled by formula from
  `ReceiptItems`. The app does not read or write it. Nothing is typed into it.
- Columns: FTI ControlNo, Date - SI, SI Number, Date - BI, BI No, Date - OR, OR No., Date - Others, Ref No.,
  TIN, Supplier Name, ADDRESS, Check No., CV No., Particulars, Gross Amount, VAT, EWT, REMARKS (blank),
  Date - DR, DR No., Date - CR, CR No.
- Lists receipts of approved liquidations only.
  "Other" liquidations are included with a blank FTI ControlNo.
- Copy into Excel with paste-values.
- Created in the live spreadsheet only after the user agrees at that step.

## Non-goals

- Reading VAT or numbers from receipt images (OCR).
- Bulk-correcting VAT on existing receipts; accounting corrects them one by one.
- Reordering or inserting columns in `ReceiptItems`.
- A history of previous values (only who and when last updated).

## Approaches considered

- **Edit references screen (chosen):** dates and checks are automatic; needs new UI.
- **Type into the sheet:** no build; dates typed by hand and nothing validates.
- **Require numbers from technicians (added as prevention):** stops new gaps but does not fix existing receipts.

For prevention, chosen: forced VAT choice, reference on every receipt, and approver check. Supplier warning
was left out.

## Verification

- Tests for date derivation after a date correction, locked-field rejection, access, in-place update and
  `FTIControlNo` on add, edit and relink.
- Tests for the forced VAT choice, the reference rule and tick, unchanged legacy receipts, and the VAT
  recalculation on approved receipts.
- Browser check of the screen on one approved liquidation, with the user's agreement before saving real data.
