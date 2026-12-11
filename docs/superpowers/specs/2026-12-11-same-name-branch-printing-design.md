# Same-name branch: separate contract, branch address on printouts — Design

Date: 2026-12-11 · Size: small change · Follows: `2026-11-23-contract-for-client-design.md`

## Intent

IM HEALTH MEDICAL SERVICES AND WELLNESS CENTER INC. (COMP-130) has two branches, STA. CRUZ (main)
and PASAY, each needing its own contract for the same items. The customer name on the DR and service
invoice must be the company name only. STA. CRUZ's printouts must show STA. CRUZ's address. Both
branches use the same TIN.

## Goals

- A branch is a company record named `<parent name> - <branch>`, billed to the parent, used as the
  **FOR** client on its contract and DRs.
- Its DR and service invoice print the **parent's name** with the **branch's address**.

## Non-goals

- No change to contract matching, releases, or past records.
- No new sheet column or screen.
- HEMOTEK (branch is the DR's customer) and Golden East → Holy Family print as today.

## Approaches

- **A. Parent is the customer, branch is FOR (chosen by Chris).** Plain company name on contract, DR
  and invoice. Risk: a DR saved without FOR counts as PASAY and prints PASAY's address.
- B. Branch is its own customer, billed to the parent. Harder to pick wrong, but the branch suffix
  shows in contract and DR lists.

## Behavior

A **same-name branch** is a FOR company whose name is the parent's name followed by ` - ` and a
branch label (trimmed, case-insensitive), and which is billed to that parent.

- **DR** (every preview and print path, Aerich form): name = parent, address = branch, TIN = branch
  TIN, or the parent's when blank. The `For:` line stays.
- **Service invoice** (screen preview, printout and saved copy): the same rule, only when the invoice
  came from a DR with a FOR branch and is billed to the parent. The `Service location:` line stays.
- A blank branch address falls back to the parent's.

## Data entry (Chris, after release)

1. Add customer `IM HEALTH MEDICAL SERVICES AND WELLNESS CENTER INC. - STA. CRUZ`: billing company
   COMP-130, STA. CRUZ address, and the TIN on STA. CRUZ's BIR 2303 (Chris says it is the same as
   PASAY's). The name must be spelled exactly like this, or printouts silently show
   PASAY's address.
2. Add one contract under IM HEALTH with FOR = STA. CRUZ, description `STA. CRUZ`, and the same
   three items as CTR-0014.
3. Set CTR-0014's description to `PASAY`. Leave its FOR blank, so PASAY DRs match as before.
4. On every STA. CRUZ DR, set FOR = STA. CRUZ, and link the DR on its service invoice.

## Known limit

The app preselects a PMS contract on a service invoice from what the DR released, but does not stop
someone picking the other branch's contract. The descriptions in steps 2 and 3 make the two
options readable.

## Calls made, open to correction

- **COMP-130 stays the PASAY record**, although STA. CRUZ is the main branch. Its past DRs and
  invoices read their address from it, so changing it would reprint PASAY history with STA. CRUZ's
  address.
- The `For:` and `Service location:` lines stay, so the two branches can be told apart.

## Left to the builder

Where the shared rule lives and its tests.
