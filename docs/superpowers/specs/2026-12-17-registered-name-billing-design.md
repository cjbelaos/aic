# Service Invoices bill the registered company, the center goes in the remarks

Status: awaiting approval

## Intent

Multi-center customers (B. Braun Avitum, Hemotek, Global Reliance, and any added
later) reject Service Invoices that are not addressed to the registered company. The
center must appear only as a remark ("Service location: ..."). Nine issued invoices
were addressed to a center and must be cancelled and re-made.

## Goals

- A Service Invoice is addressed to the registered company, with its address and TIN.
- The center prints as "Service location: <center>" under the items.
- No code change is needed for a new multi-center company: setting **Billing Company**
  on its center records (Companies page, existing field) is enough.
- The nine invoices are cancelled and re-made correctly.

## Not doing

- Delivery Receipts, Sales Invoices, proformas and quotations are unchanged.
- No change to the "same-name branch" rule (IM Health) or to DR-linked invoices, which
  already bill the Billing Company and print the service location.
- No change to prices, items or numbering rules.

## Never

- Print a center name as the customer, or the center's address/TIN in place of the
  registered company's (Chris: registered address).
- Lose the center that owns a PMS contract or Sales Order: the contract and order stay
  on the center; only the printed customer changes.

## Design

**Companies data (live, with backup, listed for Chris to approve first):** set
Billing Company on the B. Braun centers (to COMP-24) and the Global Reliance branches
COMP-91 to COMP-94 (to COMP-90). Hemotek is already set (COMP-114). COMP-398
"BBRAUN AVITUM PHILS." has no TIN/address and is left alone.

**Create and edit form (`service-invoices-client.tsx`):**
- A company that has a Billing Company is not offered as the customer.
- With a DR linked: unchanged (customer is the Billing Company, service location from the DR).
- With no DR: after choosing the registered company, a **Service location** dropdown
  lists its centers (optional). Choosing one stores the same `serviceContext` a DR
  would, so the print line, the PMS contract picker (contracts of the chosen center),
  the Sales Order owner check and service reports work unchanged.

**Server:** creating or re-pointing an invoice to a company that has a Billing Company
is refused with "Bill <registered company> and set the service location." Existing
invoices are untouched.

**Corrected copy:** when the original's customer has a Billing Company, the copy uses
the registered company as customer and the old customer as service location; DR, PMS
contract, items and discount carry over. The copy is a draft with no invoice number
(Chris adds the new paper number and finalizes).

**The nine invoices** (#1745, #1779, #1761, #1762, #1763, #1764, #1875, #1890, #1891):
cancelled with the reason "Addressed to the center instead of the registered name" and
each given a draft replacement, using the corrected copy above.

## Order of work

1. Chris approves the Companies list. 2. Code and tests. 3. Link centers on the live
sheet (backup first). 4. Cancel and re-make the nine. Cancelling comes last, so no
replacement is made with the old behavior.

## Left to the builder

- Wording of the dropdown and error text; where the center list is computed.

## Checks

- Tests: customer list hides centers; service location sets `serviceContext`; server
  refusal; corrected copy swaps customer and keeps contract/DR; print shows the
  registered name, registered address/TIN and the remark.
- Manual: create from a B. Braun center with and without a DR; a Global Reliance PMS
  invoice for Kawit; print preview of each.
