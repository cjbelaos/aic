# Same-name branch printing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans.

**Goal:** A DR or service invoice FOR a same-name branch prints the parent's name with the branch's address.

**Architecture:** One pure rule in `src/lib/deliveryPrintForm.ts`. The DR changes only in `deliveredToParty`
(every DR path already sends `forCompanyName/Address/Tin`). The invoice changes where the server reads the
customer's address and TIN.

**Spec:** `docs/superpowers/specs/2026-12-11-same-name-branch-printing-design.md`

## Global Constraints

- Same-name branch: FOR company named `<parent name> - <label>`, trimmed, case-insensitive.
- Blank branch address or TIN falls back to the parent's.
- Golden East form and HEMOTEK invoices print as before.

## Review Focus

- HEMOTEK-style invoice (branch is the DR company, no `drCompanyId`): parent address unchanged.
- Billing customer changed on an invoice edit: the branch address does not follow another customer.
- Different-name FOR client (Holy Family): unchanged.

### Task 1: rule and DR

- [ ] Failing tests in `scripts/delivery-release-tests/print-form-test.ts`
- [ ] `isSameNameBranch(parentName?: string, branchName?: string): boolean`; use it in `deliveredToParty`
- [ ] `npm run test:delivery-releases` passes

### Task 2: service invoice

- [ ] Failing tests for `billedPartyDetails(customer, companies, context?): { address: string; tin: string }`:
      applies only when `context.drCompanyId === customer.companyId` and the `context.serviceCompanyId`
      company is billed to the customer and is a same-name branch
- [ ] Use it in `src/lib/invoiceRepository.ts` (create, template PDF) and
      `src/app/api/service-invoices/[invoiceNo]/route.ts`
- [ ] `npm run test:delivery-releases`, `test:contracts`, `test:sales-invoices`, `tsc`, `eslint` pass
