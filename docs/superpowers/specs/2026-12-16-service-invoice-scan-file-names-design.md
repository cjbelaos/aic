# Service Invoice scan file names

Date: 2026-12-16
Status: approved

## Why

Scanned Service Invoices are found by file name in Google Drive. The current name,
`SR-{date}-{No.}-{Customer}`, puts the date first and does not say which month a PMS
invoice bills. Before the app, the team wrote that month into the name
(`SR-1176-WESTLAKE(PMS APR 2026)`).

## Naming rules

| Invoice | Name |
| --- | --- |
| PMS | `SR-{No.}-{Customer} (PMS {period}) (MM-DD-YYYY).{ext}` |
| Not PMS | `SR-{No.}-{Customer} (MM-DD-YYYY).{ext}` |

Examples:

- `SR-1733-B.BRAUN AVITUM PHILIPPINES INC. (PMS OCT 2026) (10-10-2026).pdf`
- `SR-1801-B.BRAUN AVITUM PHILIPPINES INC. (PMS NOV 2026-JAN 2027) (11-05-2026).pdf`
- `SR-1740-B.BRAUN AVITUM PHILIPPINES INC. (10-10-2026).pdf`

The date in the last parentheses is the invoice date. Customer name, character
sanitizing and extension handling stay as they are today.

### Which invoices are PMS

Every invoice whose category, as the Service Invoice register shows it, includes `PMS`:
PMS contract billing, a manually picked PMS category, or a PMS Sales Order category.

The upload route must reuse the register's category logic (`categoryForInvoice` in
`src/lib/serviceInvoiceFilters.ts`, `deriveOrderCategory` in
`src/lib/salesOrders/domain.ts`, including the Delivery Receipt to Sales Order link),
so the file name cannot disagree with the list. The lookup maps those functions need are
built today inside `src/app/api/service-invoices/route.ts`; move that into a helper both
routes call. Test for `PMS` as one of the ` / ` separated labels, not as a substring.

It follows that a Sales Order mixing Service and PMS items shows as `Service` and gets
no tag.

### Period

The period is the one being billed, read from the invoice line descriptions
(`ServiceInvoiceItems`):

| Line | Period |
| --- | --- |
| `PMS FOR THE MONTH OF SEPTEMBER 2026` | `SEP 2026` |
| `PMS FOR THE QUARTER OF OCTOBER 2026 TO DECEMBER 2026` | `OCT-DEC 2026` |
| `PMS FOR THE QUARTER OF NOVEMBER 2026 TO JANUARY 2027` | `NOV 2026-JAN 2027` |

- Months are three uppercase letters (`SEP`, not `SEPT`).
- If no period can be read, use the month of the invoice date.
- Hand-typed lines: any line of a PMS invoice counts, whether or not it says `PMS`.
  A month name is read in full or as three letters. The first match wins.
- A month with no year (for example `MONTHLY PMS FOR THE MONTH OF AUGUST`, copied from
  a Delivery Receipt) takes the year that puts it closest to the invoice date, so a
  December line on a January invoice gets the previous year.

## Scope

1. **Shared naming code** (`src/lib/scannedCopyFileName.ts`): the new SR order, the
   optional PMS period and the description parsing. It stays free of imports, because
   the rename script transpiles it on its own.
2. **Upload route** (`src/app/api/service-invoices/upload-scanned/route.ts`): find the
   category and line descriptions, and pass them to the naming code.
3. **Rename script** (`scripts/rename-scanned-copies.mjs`): add a Service Invoice only
   option that applies the same rules to existing scans. The dry run writes its CSV
   first, and nothing is renamed until Chris has reviewed it. The CSV shows, per file,
   whether it was treated as PMS and whether the period came from a line or from the
   invoice date. The script loads `categoryForInvoice` and `deriveOrderCategory` from
   their source files (transpiled, with their unrelated imports stubbed) rather than
   copying them.

The new SR order applies to PDFs and images alike.

## Non-goals

- Delivery Receipt and Sales Invoice names do not change.
- Files added to Drive by hand, not linked to an invoice in the app, are not touched.
- Editing an invoice does not rename its scan. Uploading again or rerunning the script does.

## Approaches

- **Extend the shared naming code (chosen).** Uploads and the rename script keep one
  set of rules.
- **A separate Service Invoice naming routine.** Leaves DR and SI code untouched, but
  uploads and the script could drift apart.

## Testing

- Each example above, plus the fallback month, a hand-typed PMS line and a month with no
  year across a year end.
- DR and SI names are identical to before (`scripts/test-scanned-copy-file-name.cjs`;
  its old SR expectation changes).
- The upload route names contract, manual and Sales Order PMS invoices with the tag,
  and others without it.
- `scripts/test-service-invoice-tracking.cjs` exercises the upload path and needs stubs
  for the route's new lookups.
