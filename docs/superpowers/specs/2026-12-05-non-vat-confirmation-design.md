# Non-VAT receipts need manager confirmation

Status: approved 2026-12-05 (one decision at a time; the 29 pending liquidations also need it)

## Why

Technicians choose Non-VAT to avoid entering the TIN and invoice number. A lock would block genuine Non-VAT
receipts (999 of 1,414 receipts on 2026-12-05 carry no VAT), so each one is instead checked by a manager.

## Goal (as chosen)

The technician marks "Non-VAT" with a reason and can submit. The liquidation cannot be approved until a
manager or above confirms or sends back each Non-VAT receipt.

## Design

- **Technician form:** choosing Non-VAT requires a reason: "Supplier is not VAT-registered",
  "No official receipt (fare, tip and similar)", or "Other" with typed text. VAT receipts are unchanged.
- **"Receipt has no number":** stays available for Non-VAT receipts and is shown in red to the confirmer.
- **Approval view:** each Non-VAT receipt shows date, description, supplier, gross, reason, number or
  "No number", and its image, with **Confirm** and **Send back**. A "Confirm all remaining" button is not
  offered, so each receipt is decided individually.
- **Approve** is disabled until every Non-VAT receipt is confirmed. The server enforces this.
- **Send back:** needs a comment. The liquidation becomes "Requested for change" and the comment lists the
  receipts sent back.
- **Who can confirm:** positions Manager, General Manager, CFO, COO, CEO, and Super Admins, among those who
  can already approve that liquidation. Supervisors cannot. Nobody confirms their own receipts except a
  Super Admin. An approver below Manager cannot approve while a Non-VAT receipt is unconfirmed.
- **Auto-approval:** a requester who needs no approval cannot be auto-approved with unconfirmed Non-VAT
  receipts; submission asks for an approver instead.
- **Edits:** changing a confirmed receipt clears its confirmation. Unchanged receipts keep it. Confirmation
  values are set only by the server.
- **Edit references (approved):** switching VAT off there records the editor as confirmer.
- **Existing liquidations:** already approved ones are untouched. Those not yet approved (29 submitted on
  2026-12-05) need confirmation too.
- **No empty required inputs:** a liquidation cannot be submitted or approved while any receipt is missing
  Supplier Name, Address, TIN (VAT), a reference number or the "no number" tick (a VAT receipt needs a
  number), or a Non-VAT reason. A Non-VAT receipt with something missing cannot be confirmed, only sent back.
  So old pending Non-VAT receipts, which have no reason, go back to the technician. This replaces the earlier
  allowance for unchanged old receipts at submission; saving other edits is still allowed.
- **Switching VAT off in Edit references** stores the reason "Corrected by Admin/CFO".
- **Sheet:** new last columns `AI` NonVatReason, `AJ` NonVatConfirmedBy, `AK` NonVatConfirmedAt. The columns
  are added to the live sheet, with the user's agreement, before the code is deployed.

## Non-goals

- Restricting who may choose Non-VAT.
- Free categories that skip confirmation.
- Reading VAT from receipt images.

## Approaches

- **Request and confirm (chosen):** nothing blocks the technician; managers check more receipts.
- **Request and confirm, with free categories:** less checking; mislabelled categories slip through.
- **Strict lock:** strongest; managers do data entry and technicians wait.

## Left to the builder

Layout within the existing approval dialog, and test structure.
