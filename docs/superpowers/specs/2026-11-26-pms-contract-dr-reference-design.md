# PMS / Contract reference type on Delivery Releases — design

Date: 2026-11-26 · Status: draft for approval

## Why

DR #4109 (SANTA CRUZ LAGUNA POLYMEDIC INC.) was made as a contract release but has no
line items. The edit form has no notion of a contract DR: it opens such a DR in
"Sales Order" mode, and saving an edit never touches the ContractReleases rows that
drive "owed" on the agreement. The user needs to tag a DR as a PMS / Contract release,
pick the agreement, and maintain its line items, with the agreement's counts following.

## Goals

- A fourth reference type, **PMS / Contract**, on the New DR and Edit DR forms.
- Choosing it shows an **agreement picker** (one agreement per DR).
- Line items are restricted to the chosen agreement's registered (Active) contract items.
  No free-text rows, no other products.
- **The agreement follows the edit**: saving a PMS / Contract DR replaces its release rows
  so owed goes up or down to match the current items, date and agreement.
- Quantity above what is owed is **allowed with a warning** (same wording as the Release
  sheet: the extra will not pay future periods).
- A DR saved with an agreement remembers it, even with zero items.

## Non-goals

- No change to how periods/owed are computed (ledger stays as is).
- No backfill job for historical DRs.
- No change to the printed DR layout.
- No manager-approval gate for over-owed quantities.

## Anti-goals (would be a failure even if it "works")

- An edit that double-counts (old rows still counted next to the new ones).
- A contract DR that silently keeps counting after it is switched to another reference type.
- An agreement ID leaking into column E (printed/invoiced as an SO/TR number).

## Approaches considered

- **A. Store the agreement on the DR (new column AB) and rewrite release rows on save.**
  Chosen. Only option that handles an empty contract DR like #4109; mirrors how No charge
  added columns Z/AA with short-row-safe reads.
- B. Infer contract mode/agreement from existing release rows, no new column. Rejected:
  #4109 has no rows, so it could never be recognised or re-attached.
- C. Put the agreement ID in column E. Rejected: E is printed and read by invoices/SO-TR
  matching as an SO/TR number.

## Design

### Data

- `DeliveryReceipts` column **AB `ContractId`** (e.g. `CTR-0012`). "" for non-contract DRs.
  Rows shorter than AB read as "" (same pattern as Z/AA).
- Column E stays "" for contract DRs; column S stays "".
- ContractReleases schema unchanged.

### Reference mode (`src/lib/deliveryReference.ts`)

- Add mode `CONTRACT` (label "PMS / Contract", description along the lines of
  "Release items owed on a customer agreement.").
- `resolveDeliveryReference`: `CONTRACT` requires a `contractId`; clears Sales Order, TR
  and no-charge values (modes stay mutually exclusive).
- Mode of a stored record, in order: Sales Order id → `SALES_ORDER`; column AB set →
  `CONTRACT`; no-charge reason → `NO_CHARGE`; TR number → `TR_NUMBER`.
  *Builder's call:* if AB is empty but the DR has live (not Deleted/Cancelled) release
  rows, treat it as `CONTRACT` with that rows' `contractId` so pre-existing contract DRs
  open correctly without a backfill.
- Invoices keep offering only Sales Order / TR (exclude `CONTRACT` like `NO_CHARGE`).
- List/preview kind label: "PMS / Contract" with the agreement id.

### Form (create and edit, `delivery-releases/page.tsx` + reference field component)

- Third→fourth choice button "PMS / Contract". Selecting it shows a searchable agreement
  picker listing the customer's **effective-Active** agreements (id, description, PO no.).
- Picking an agreement sets the DR's FOR client from the agreement (as the Release sheet
  does) and, for PO-type agreements, the PO No.
- *My call:* when switching into `CONTRACT` (or changing agreement), pre-fill the item list
  with the agreement's items that are owed now (quantity = owed), like the Release sheet.
  On edit, an existing DR's items are kept if they belong to the agreement; lines that
  don't are flagged and must be removed before saving.
- Each line's product picker offers only that agreement's Active contract items. A line
  shows "owed N" and the amber over-owed warning when quantity > owed. Owed shown on edit
  excludes this DR's own current rows (otherwise editing would look like double counting).
- "Add Item" adds a contract-item row; free-text/manual rows are unavailable in this mode.
- The old `fromRelease` / `isContractRelease` create path is replaced by `CONTRACT` mode.

### Server

- **POST /api/deliveries**: with `referenceMode: "CONTRACT"`, write AB; every line must map
  to a contract item of that agreement (reject otherwise); build release rows as today
  (`validateContractLines` + `buildContractReleaseRows`). *Change:* also write rows for a
  draft — the ledger already ignores rows whose DR is not created/printed/completed, so
  the count appears automatically when the DR is later printed.
- **PUT /api/deliveries/[id]** (new behaviour), inside the same lock the create flow uses
  for release writes:
  1. If the saved mode is `CONTRACT`: validate lines against the agreement, mark this DR's
     existing live release rows `Deleted`, append fresh rows from the current items/date.
  2. If the DR had live release rows and the new mode is not `CONTRACT`: mark them
     `Deleted` and clear AB.
  3. Otherwise: no release-row changes.
  Rows are always rewritten on a contract save (status gating is left to the ledger).
- Validation for an edit accepts the DR's **own stored agreement** even if it has since
  stopped being Active, as long as the agreement exists and belongs to the customer/FOR
  client (*my call*: otherwise old contract DRs become uneditable once a term ends).
  Choosing a *different* agreement requires it to be Active.
- New helper in `contractReleaseSheets.ts`: `markReleasesDeletedForDr(drNumber)` (batch
  update, reusing the soft-delete logic in `deleteDeliveryReceipt`).

### Guards

- Existing checks that ask "does this DR have release rows?" (No-charge switch blocker,
  FOR-client lock in `deliverySheets.ts` ~L762) must count only **live** rows, or a DR
  switched away from Contract stays locked forever.
- *My call:* switching a DR out of `CONTRACT`, or to a different agreement, is refused
  while the DR is linked to a live invoice (same rule and message style as No charge).
- No charge still refuses a DR with live release rows; the user switches it out of
  PMS / Contract first (which removes the rows), then to No charge.

### Release sheet (`contract-releases/release-sheet.tsx`)

- Remove "Add extra item (not counted)" so every line on a contract DR is a contract item.
- Send `referenceMode: "CONTRACT"` and `contractId` so the DR is tagged from birth.

### Follow-up, separate from this feature

- Find out how DR #4109 was saved with no items (Release sheet requires ≥1 item) and
  whether its ContractReleases rows exist. Report before fixing.

## Tests (focused, existing harnesses)

- `scripts/delivery-release-tests/reference-test.ts`: `CONTRACT` resolve/validation, mode
  detection order incl. AB and live-rows fallback, short rows.
- `scripts/contract-release-tests/lines-test.ts`: own-stored-agreement acceptance on edit;
  non-agreement product rejected.
- New pure test for the rewrite planner: given old rows + new lines → rows to delete and
  rows to append (no double count; switch-away deletes all; Deleted rows ignored).

## Left to the builder

Exact copy text, picker layout, whether the rewrite planner lives in
`contractReleases/lines.ts` or a new module, and the lock helper name.
