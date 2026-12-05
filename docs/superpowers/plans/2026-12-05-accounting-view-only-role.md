# Accounting (View Only) Role Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A per-user role that can only view and export Service Invoices and Sales Invoices.

**Architecture:** A pure allow-list function, enforced for role 3 by `src/proxy.ts` (default deny). The existing invoice screens get a `viewOnly` prop that removes editing controls and skips editing-only data loads.

**Tech Stack:** Next.js 16 (App Router, Proxy on the Node.js runtime), React, TypeScript, Node 24 for tests.

**Spec:** `docs/superpowers/specs/2026-12-05-accounting-view-only-role-design.md`

## Global Constraints

- Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md` before writing the proxy (AGENTS.md). Do not set `runtime` in it.
- Role id is `3`; label is exactly `Accounting (View Only)`.
- Super Admin allow-list accounts are never restricted.
- Admin (1) and User (2) behaviour must not change.
- No new dependencies.
- Branch: `feat/accounting-view-only`.
- Routes that accept requests with no login are out of scope.

## Review Focus

1. Sibling routes that look like an invoice number (`/api/service-invoices/save-pdf`, `tracker-sync`, `upload-scanned`, `test-duplicate-items`) and deeper paths (`/{no}/manual-completion`) must be refused. Tested in Task 1.
2. An API path containing a dot (`DELETE /api/companies/x.png`) must still pass through the check, not slip past the static-file exclusion. This is a property of the matcher, so the HTTP check in Task 4 owns it.
3. A Super Admin given role 3 keeps full access. Tested in Task 4.
4. Deep links and leftovers (`?salesOrderId=`, a stored invoice prefill, a linked draft invoice) must never open an editor. Checked in Task 3.
5. A mobile token issued before the role change keeps working until it expires (30 days). Not covered by this design; report it to the user in Task 4.

---

### Task 1: Server check

**Files:**
- Create: `src/lib/auth/accountingAccess.ts`
- Create: `src/proxy.ts`
- Create: `scripts/test-accounting-access.cjs`
- Modify: `src/lib/auth/session.ts` (next to `isAdminUser`)
- Modify: `src/app/api/mobile/login/route.ts` (after the password check)

**Interfaces:**
- Produces, in `accountingAccess.ts` (no imports, safe for client and plain Node):
  - `ACCOUNTING_ROLE_ID = 3`
  - `ACCOUNTING_HOME = "/dashboard/service-invoices"`
  - `isAllowedForAccounting(method: string, pathname: string): boolean`
- Produces, in `session.ts`: `isViewOnlyUser(user: SessionUser): boolean` (role is `ACCOUNTING_ROLE_ID` and not `isSuperAdmin(user)`)

- [ ] **Step 1: Write the failing test** `scripts/test-accounting-access.cjs`

```js
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const fixture = { exports: {} };
const output = ts.transpileModule(fs.readFileSync("src/lib/auth/accountingAccess.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
new Function("module", "exports", output)(fixture, fixture.exports);
const ok = fixture.exports.isAllowedForAccounting;

const allowed = [
  ["GET", "/"], ["GET", "/dashboard/service-invoices"], ["GET", "/dashboard/sales-invoices"],
  ["GET", "/api/auth/me"], ["GET", "/api/companies"], ["GET", "/api/users"],
  ["GET", "/api/images/drive/abc123"],
  ["GET", "/api/service-invoices"], ["GET", "/api/service-invoices/1801"],
  ["GET", "/api/sales-invoices"], ["GET", "/api/sales-invoices/55"],
  ["POST", "/api/auth/login"], ["POST", "/api/auth/logout"],
];
const blocked = [
  ["POST", "/api/service-invoices"], ["PUT", "/api/service-invoices/1801"],
  ["PATCH", "/api/service-invoices/1801"], ["DELETE", "/api/sales-invoices/55"],
  ["GET", "/api/service-invoices/save-pdf"], ["GET", "/api/service-invoices/tracker-sync"],
  ["GET", "/api/service-invoices/upload-scanned"], ["GET", "/api/service-invoices/test-duplicate-items"],
  ["GET", "/api/sales-invoices/upload-scanned"], ["GET", "/api/service-invoices/1801/manual-completion"],
  ["POST", "/api/users"], ["GET", "/api/users/some-id"], ["POST", "/api/companies"],
  ["DELETE", "/api/companies/x.png"], ["POST", "/api/collections/history"],
  ["GET", "/api/purchase-orders"], ["GET", "/api/a-route-added-later"],
  ["GET", "/dashboard"], ["GET", "/dashboard/users"], ["POST", "/dashboard/service-invoices"],
];
for (const [m, p] of allowed) assert.equal(ok(m, p), true, `${m} ${p} should be allowed`);
for (const [m, p] of blocked) assert.equal(ok(m, p), false, `${m} ${p} should be blocked`);
console.log("accounting access: ok");
```

- [ ] **Step 2: Run** `node scripts/test-accounting-access.cjs`. Expected: FAIL, `ENOENT` for `accountingAccess.ts`.

- [ ] **Step 3: Implement `accountingAccess.ts`** with exactly the allow table in the spec. `{invoiceNo}` and `{fileId}` are one path segment; the four sibling route names in Review Focus 1 are not invoice numbers.

- [ ] **Step 4: Run the test again.** Expected: `accounting access: ok`. Add `"test:accounting-access": "node scripts/test-accounting-access.cjs"` to `package.json`.

- [ ] **Step 5: Add `isViewOnlyUser` and write `src/proxy.ts`**
  - If `npm run build` objects to `session.ts` (it imports `next/headers`) inside the proxy, move token signing and parsing into a module without that import.
  - Export `proxy(request: NextRequest)`. Read cookie `aic_session` with `request.cookies`, verify with `parseSessionToken`.
  - No session, or not `isViewOnlyUser`: `NextResponse.next()`.
  - Allowed by `isAllowedForAccounting(request.method, request.nextUrl.pathname)`: next.
  - Otherwise: paths under `/api/` get 403 `{ "error": "Your account is view only." }`; page `GET`s redirect to `ACCOUNTING_HOME`; other page methods get 403.
  - `export const config = { matcher: ["/api/:path*", "/((?!api|_next|.*\\..*).*)"] }`. The first entry covers every API path, including ones with dots.

- [ ] **Step 6: Refuse mobile login** for a user with role 3 who is not `isSuperAdminUserId(user.userId)`: status 403, `{ "error": "This account is view only and cannot use the mobile app." }`, before `updateLastLogin`.

- [ ] **Step 7: Verify** `npx tsc --noEmit` and `npx eslint src/proxy.ts src/lib/auth src/app/api/mobile/login`. Expected: no new errors.

- [ ] **Step 8: Commit** `feat: restrict the Accounting view-only role on the server`

### Task 2: Assign the role and trim the shell

**Files:**
- Modify: `src/app/dashboard/users/page.tsx:63-66, 140, 460-463`
- Modify: `src/components/app-sidebar.tsx` (`sections`)
- Modify: `src/components/user-menu.tsx:131-171`

**Interfaces:**
- Consumes: `ACCOUNTING_ROLE_ID` from `@/lib/auth/accountingAccess`.

- [ ] **Step 1: Confirm role id 3 is unused.** Read column G of the `Users` tab with a throwaway read-only script in the scratchpad. Do not rely on the Users page: it shows unknown roles as "User". Expected: only 1, 2, `admin`, `user` or blank. If a 3 exists, stop and ask the user.
- [ ] **Step 2: User Management.** Add `3: "Accounting (View Only)"` to `ROLE_LABELS` and a matching `SelectItem value="3"`. The users API already stores any numeric role; no server change.
- [ ] **Step 3: Sidebar.** When `roleId === ACCOUNTING_ROLE_ID && !superAdmin`, render a single section `Sales & Collections` containing only Service Invoices and Sales Invoices, expanded (the group currently opens by default only for `Main`, but also opens when it holds the active page). Skip the sidebar access probes (`reports/*/access`, `fti/fuel-price`, and `quotation-requests/summary` if present) for this role.
- [ ] **Step 4: User menu.** For the same condition, show the role text `Accounting (View Only)` and omit the e-Signature button and its file input. The notification bell already hides itself for non-admins.
- [ ] **Step 5: Verify** `npx tsc --noEmit`. Expected: no new errors.
- [ ] **Step 6: Commit** `feat: add the Accounting view-only role to user management and navigation`

### Task 3: View-only invoice screens

**Files:**
- Modify: `src/app/dashboard/service-invoices/page.tsx`, `src/app/dashboard/sales-invoices/page.tsx`
- Modify: `src/app/dashboard/service-invoices/service-invoices-client.tsx`

**Interfaces:**
- Consumes: `isViewOnlyUser(session)` from Task 1.
- Produces: `ServiceInvoicesClient` prop `viewOnly: boolean`, passed by both pages.

Line numbers are from before this task.

- [ ] **Step 1: Pass `viewOnly`** from both pages.
- [ ] **Step 2: Keep reporting.** Define `canReport = isAdmin || viewOnly` and use it for the Summary tab and Export (lines 205-206, 1870, 2134, 2192). Sync to tracker (1878) and Update payment (815) stay on `isAdmin`.
- [ ] **Step 3: Remove editing controls** when `viewOnly`: Bulk upload and Create New (2103-2113); `onCreateNew` on `EntityTable` (2173, pass `undefined`); category button becomes plain text (884); row actions keep only View details and View stored attachment (1083-1222, including Service Report buttons). Add `viewOnly` to the columns `useMemo` dependencies.
- [ ] **Step 4: Close the side doors** when `viewOnly`: the linked-invoice link opens details even for a draft (970); the stored-prefill effect (453) and the `?salesOrderId=` effect (1362) do nothing. `?view=` stays.
- [ ] **Step 5: Skip loads** when `viewOnly`: service report list (234), delivery receipts (445), delivery user list (511). Keep companies and `/api/auth/me`.
- [ ] **Step 6: Look for missed controls.** Search the file for `setModalOpen(true)`, `setEditTarget(`, `setBulkScanOpen(true)`, `handleUploadClick`, `setDeleteTarget(`, `setCancelTarget(`, `setCategoryTarget(`, `setPaymentTarget(`, `openCreateModal`. Expected: every call site is unreachable when `viewOnly`.
- [ ] **Step 7: Verify** `npx tsc --noEmit` and `npx eslint` on the three files. Expected: no new errors compared with before the task.
- [ ] **Step 8: Commit** `feat: show invoice registers in view-only mode for Accounting`

### Task 4: End-to-end proof

Any helper script for these checks stays in the scratchpad.

- [ ] **Step 1: Confirm the allowed reads write nothing.** Read the `GET` handlers of both invoice list routes, both detail routes, `/api/companies`, `/api/users` and `/api/images/drive/[fileId]`, including the functions they call. Expected: no sheet or Drive writes. If one writes, stop and report it.
- [ ] **Step 2: Run** `npm run test:accounting-access` and `npm run build`. Expected: pass; the build output lists the Proxy.
- [ ] **Step 3: HTTP checks against `npm run dev`.** The dev server uses the live spreadsheet, so send **only GET requests**, plus the one write named below. Mint cookies in `createSessionToken`'s format, signed with `AUTH_SESSION_SECRET` or the dev secret.
  - Role 3: `GET /api/service-invoices` 200; `GET /api/purchase-orders` and `GET /api/purchase-orders/x.png` 403 (the dotted path proves the matcher); `GET /dashboard/users` redirects to `/dashboard/service-invoices`.
  - Role 3, write: `POST /api/service-invoices` with `{}` returns 403. First read that handler and confirm it rejects `{}` before any write; if it does not, skip this request.
  - Role 1: the two purchase-order GETs are not 403.
  - Role 3 with a Super Admin `userId`: `GET /api/purchase-orders` is not 403.
  - Role 2: `GET /dashboard` 200.
- [ ] **Step 4: Browser check.** Log in through the login form as a role 3 user: it must land on Service Invoices. (Needs a test account; ask the user to create one or approve creating it.) Then on both registers: no error toasts, only View and attachment actions, filters work, Excel and PDF export download, details open, Print produces a PDF with the signature. Check the console: no failed requests.
- [ ] **Step 5: Regression check** as an Admin session: Create New, row actions and Export are still there.
- [ ] **Step 6: Report** results to the user, including anything not verified, Review Focus 5, and the deferred no-login routes. Commit any fixes. Refresh the AIC `handoff.md` in the KOS vault.
