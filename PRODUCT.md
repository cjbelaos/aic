# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Internal operations staff. Day-to-day work in the Service Invoices screens (Create, Edit, finalize, payments, scans) is done by the Admin / owner and Superadmin roles. Technicians and sales staff are not the primary operators of these screens. Used mainly on desktop in the office, sometimes on a phone.

## Product Purpose
An internal operations platform that records and tracks the company's documents (delivery releases, sales orders, service invoices, payments) with Google Sheets as the database. For service invoices, success means the app mirrors the paper invoice accurately, keeps payment and scan status current, and lets the admin find and correct any invoice without creating a mismatch with the paper copy.

## Positioning
The paper, pre-numbered invoice is the legal original. The app records and mirrors it, so the invoice number is typed from the paper copy and never auto-assigned (the app only suggests the next number).

## Operating Context
- Invoices are pre-numbered paper documents; the number is entered from paper.
- Service invoices link to Delivery Receipts (DR) and Sales Orders, and can be PMS quarterly billing with advance periods.
- Payments and scanned copies are recorded after the fact; a tracker and payment sheet are reconciled against the app.
- Desktop first, with phone usable (preserve desktop workflows, make phone usable).

## Capabilities and Constraints
- Data lives in Google Sheets; no relational database.
- Next.js 16 (breaking changes vs. older versions; read `node_modules/next/dist/docs/` before writing code), React, shadcn/Radix UI, Tailwind, sonner toasts.
- Role id 1 = Admin. Delete flows use `ConfirmDeleteDialog` (typed "delete"); Reject flows use `ConfirmRejectDialog`; no browser-native `window.confirm` for those.
- Void requires a reason and an unpaid invoice; Cancel and replace and Delete are separate end-of-life paths.
- Secrets only in `.env.local`.
- Undecided: whether the app will ever become the original numbering authority for service invoices.

## Evidence on Hand
Durable project context lives in the KOS vault at `C:\Users\chris\KOS\02 - Projects\Active\AIC\`. No customer testimonials, benchmarks, or usage metrics are on hand; do not invent them.

## Product Principles
1. The paper invoice is the source of truth; the app must never silently diverge from it.
2. Irreversible or numbered-document actions (finalize, void, cancel and replace, delete) are deliberate, reasoned, and reversible-looking only where they truly are.
3. Built for expert admins doing repeated work: scanability and speed over decoration.
4. Desktop workflows stay intact; phone is a usable second surface, not a redesign.
5. Say what is wrong where it is wrong: inline errors, plain domain terms, one name per concept.
