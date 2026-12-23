# Service Invoice Withholding Hint Implementation Plan

**Goal:** Set the withholding checkbox from the selected customer's payment history.
**Architecture:** Pure rules in one module; a read-only GET route returns hints for all customers; the create form
derives the checkbox from the hint unless the user set it for that customer.
**Spec:** `docs/superpowers/specs/2026-12-23-service-invoice-withholding-hint-design.md`

## Review Focus
- Old and new spellings of one customer (trailing space, missing period) share history.
- Lump-sum, partial and text amounts are ignored.
- Changed tracker headers fail safely instead of giving wrong answers.
- Finalizing before the history loads must not silently print without withholding.

### Task 1: Rules
- [ ] Tests in `scripts/test-withholding-hint.cjs` for the rule table and the first three Review Focus lines
- [ ] `src/lib/serviceInvoiceTracker/withholding.ts`: `customerKey(name)`, `withholdingHints(rows): Record<string, WithholdingHint>`

### Task 2: Route and form
- [ ] `GET /api/service-invoices/withholding-hints`, session required
- [ ] `getWithholdingHints()` in `service-invoice.service.ts`
- [ ] Create form: derived checkbox, note under it, wait guard on finalize and draft
- [ ] Type check, lint, existing tracker tests, read-only run on the live tracker
