# Accounting (View Only) role: short design

Status: approved

## Intent
People in the Accounting Department need to view and export Service Invoices and Sales Invoices,
and change nothing.

## Goals
- A new role, **Accounting (View Only)**, assigned per user in User Management (one or several people).
- It sees Service Invoices and Sales Invoices: list, search, filter, invoice details, scanned copy
  and stored attachment links, and Excel/PDF export.
- The server refuses everything else for this role, including routes added later.

## Non-goals
- Access to any other page.
- Automatic restriction by department. Other Accounting staff keep their current access.
- Fixing routes that accept requests with no login (for example company edit/delete and logging a
  collection). **Separate task, recommended next.** Until then this role limits the account, not
  someone calling those routes while logged out.
- Google Drive permissions. Opening a scanned copy depends on the file's own sharing.

## Anti-goals
- A role that only hides buttons.
- Any change in behaviour for Admin or User accounts.

## Approaches
1. **Existing invoice screens in view-only mode, plus a central server check.** Same filters and
   totals as staff; editing controls must be hidden on a large shared screen. **Chosen.**
2. A separate Accounting page. Less to hide, but duplicated filters and tables that can drift.

Rejected: hiding buttons only (no protection); a check in every API route (easy to miss one).

## Design

### Role
- `userRoleId = 3`. Confirm no existing user row already uses 3.
- User Management: add the option and the label; the server accepts it on create and update.
- Super Admin allow-list accounts are never restricted.
- The role is stored in the session cookie, so a change applies at the next login. A session that
  is already open keeps its old access for up to 7 days unless the person logs out.

### Server check (`src/proxy.ts`, Next.js 16)
- Acts only on a valid session with role 3. Everyone else passes through unchanged.
- Default deny. Allowed:

| Method | Path |
|---|---|
| GET | `/`, `/dashboard/service-invoices`, `/dashboard/sales-invoices` |
| GET | `/api/auth/me` |
| GET | `/api/service-invoices`, `/api/service-invoices/{invoiceNo}` |
| GET | `/api/sales-invoices`, `/api/sales-invoices/{invoiceNo}` |
| GET | `/api/companies` (customer filter) |
| GET | `/api/users`, `/api/images/drive/{fileId}` (preparer's signature on a printed invoice) |
| POST | `/api/auth/login`, `/api/auth/logout` |

- Static assets are excluded from the check.
- Any other API call returns 403. Any other page redirects to Service Invoices.
- The allow rule is a pure function with its own test, covering allowed reads, blocked writes on the
  same paths, and blocked unrelated paths.
- Both invoice detail GETs also copy the Sales Order's PO and TR numbers onto a linked Delivery
  Receipt when they differ. For role 3 they return the same values and save nothing. The other
  allowed GETs only read.
- The two signature reads are wider than the need: `/api/users` returns every user's public profile,
  and the image route serves any Drive file ID it is given. Signed-in users can already call both
  routes without being admin.
- The mobile app uses a different token, so mobile login refuses role 3.

### Screens
- Sidebar shows only the two invoice pages. The notification bell and signature upload are hidden.
- Both invoice pages get a view-only mode that removes: Create New, Bulk upload, upload scan, Edit,
  Delete, cancel and corrected copy, mark complete and reverse, Service Report buttons, Update
  payment, category editing, and Sync to tracker. A linked draft invoice must not open the editor.
- View-only mode keeps: details, print of a single invoice (my call: it produces a copy and changes
  nothing), attachment links, linked-invoice links, filters, export, and the Summary tab (my call:
  it is the same invoice data, and export lives there too).
- The page skips loading data it doesn't need for viewing: delivery receipts, the delivery user list
  and service report types.
- Excel and PDF export are built in the browser from the invoice list, so no extra server access is
  needed. The role only has to pass the screen's admin-only condition for Export and Summary.

## Done when
- A role 3 user can log in, land on Service Invoices, view both registers and export Excel and PDF
  with no error messages.
- Direct requests to create, edit, delete or upload return 403.
- Admin and User accounts behave as before.

## Left to the builder
File layout, how the view-only flag reaches the shared screen, and test script naming.
