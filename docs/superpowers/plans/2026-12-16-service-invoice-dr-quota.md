# DR-to-invoice read limit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans.

**Goal:** The DR-to-invoice form survives the Google Sheets read limit and never guesses the billing type.

**Spec:** docs/superpowers/specs/2026-12-16-service-invoice-dr-quota-design.md

## Global Constraints

- Retry reads only; never writes. Waits 2, 4, 8, 10 s (under the client's 30 s timeout).
- Reuse reads for 10 s, only in GET routes; never for a read that decides where to write.
- Message: "Google Sheets is busy. Wait a minute, then try again."

## Review Focus

- Failed DR/company list must not look like an empty list on the invoice screen.
- A write must drop reused reads.
- Finalize/Save as Draft must stay disabled while the DR prefill is still loading.
- Cancelling a failed form must not reopen it on the next visit.
- Reused responses must not be shared mutable objects.

## Tasks

- [ ] **1. Server read guard** — `src/lib/googleSheets.ts`: `guardReads(sheets, delays?)`, `withSharedReads(run)`. Test first: `scripts/test-sheet-read-guard.cjs` (retry on 429, give up with the busy message, no write retry, identical reads shared only inside `withSharedReads`, write clears, copies returned).
- [ ] **2. Wrap GET routes** — deliveries, companies, contracts, contract-releases, users, sales-orders, sales-orders/[id], service- and sales-invoices (list and preview). `resolveDeliveryReceiptReferences` stays outside.
- [ ] **3. Client reuse** — `src/lib/reuseFor.ts`: `reuseFor(load, ms)` returning `get()`/`clear()`; failures are not kept. `companyService.getAll({ throwOnError })`. Tested in the same script.
- [ ] **4. Form** — `service-invoices-client.tsx`: shared lists, prefill opens the form at once and keeps the stored DR until it succeeds, one Try again banner, buttons blocked while loading or failed.
- [ ] **5. Verify** — new test, existing sheet-append and billing tests, type check, lint, build.
