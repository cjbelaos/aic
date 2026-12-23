# Service Invoice: withholding tax from payment history

Date: 2026-12-23 · Status: approved by Chris in conversation

**Intent.** On a new Service Invoice, picking the customer sets "Apply withholding tax (2%)" by itself, so the
printed Total Amount Due matches what the customer pays and nobody opens the tracker per invoice.

**Source.** Accounting tracker, `Service Invoice` tab, read-only: E customer, J total, M net, N paid, Q payment date.

**Rule.** Take the customer's latest 3 clear payments (payment date, then invoice number); fewer if fewer exist.
A payment is clear when Paid is within ₱1 of the total (not withheld), or of the total less 2% or 1% of the
VAT-exclusive amount, or less 2% of the total (withheld). Lump sums, partials and rows with no EWT are ignored.

| Latest clear payments | Checkbox | Note |
|---|---|---|
| all withheld | on | rate and last invoice |
| all paid in full | off | last invoice |
| mixed | off | confirm with the customer |
| none | off | ask the customer |

- The user can always change it; their choice stays until they pick another customer.
- An unreadable tracker never blocks an invoice; a note says so.
- Applies to Sales Order and DR selection too.

**Non-goals.** Sales Invoices, existing invoices and drafts, corrected copies, writing to the tracker, printing 1%.

**Approaches.** (1) Read the tracker: follows changes by itself, no answer for customers without history.
**Chosen.** (2) A setting per customer: covers everyone, but is maintained by hand.
