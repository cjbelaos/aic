# Expense Analytics, Plan C: Shared Reports

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (native, inline). Steps use checkbox (`- [ ]`) syntax.

**Goal:** Managers and executives create one-click, no-login links to a Snapshot, Live Report or Executive Dashboard, and manage them (preview, copy at creation, regenerate, extend, revoke, view counts) in Shared Reports.

**Architecture:** Links live in a new Postgres table `aic.shared_reports` (production runs `DATA_BACKEND=postgres`; the table is deliberately **not** mirrored to Sheets). All rules sit in a pure `sharing` core tested against an in-memory repository; thin Postgres and route layers call it. Every public request resolves the token through one function, `resolveShare`, which re-checks digest, expiry, revocation, the creator's current access and the requested scope, and fails closed. Reports are built with Plan A's `buildReport`; downloads reuse Plan B's tables and renderers.

**Tech Stack:** Next.js 16 route handlers, `pg` via `src/lib/db/postgres.ts`, Node `crypto`, the existing `scripts/test-expense-analytics.cjs` harness.

**Spec:** `docs/superpowers/specs/2026-12-21-expense-analytics-design.md` ("Access and sharing"). Builds on Plans A and B (on this branch).

## Global Constraints

- Read the Next 16 docs before route/page code. Read-only against Sheets; the only new writes are to `aic.shared_reports`.
- **Never apply the migration to the live database from this session.** Write `supabase/migrations/20261221120000_shared_reports.sql` and tell the user to apply it (a stop-point: a side effect outside the worktree).
- Tokens: 32 random bytes, base64url, shown once (creation, regeneration). Only the SHA-256 hex digest is stored. Never log a raw token. Every public response: `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`. Errors for unknown, revoked and expired tokens are indistinguishable (404 `Link unavailable`).
- Show the no-login warning before creation. Defaults: receipt images and links **off**; expiry 7 days (Snapshot, Live Report), 30 days renewable (Executive Dashboard), explicit no-expiry allowed. Department ids are **frozen** at creation.
- Access: Superadmin and executive titles (CEO/CFO/COO) manage all links; a Manager manages their own links and only their own department. Anyone else is denied (reuse `getExpenseScope`). Every request re-checks the creator still has scope; the effective scope is the intersection of the frozen departments and the creator's current scope.
- Print permission hides the app's Print action only. Excel/PDF permission is enforced on the server for direct requests.
- Snapshot data is immutable after creation; access stays revocable. Regeneration invalidates the previous URL.
- Employee detail off: names and ids are masked ("Employee 1…") in the model itself. Descriptions off: blanked. Receipt URLs never leave the server unless receipts are on, and then only through the token-checked image route.
- Branch `feat/expense-exports` (continues Plan B).

## Review Focus

1. A token for a revoked, expired, regenerated-away or never-issued link returns the same 404 and no data (Task 2).
2. Creator demoted or deactivated after creating the link: the link stops working (Task 2).
3. A Live/Executive request for a department or dates outside the link's configured scope is refused, not clamped (Task 2).
4. A department added after creation never appears in an existing link (Task 2).
5. Snapshot keeps its figures after a later approval changes live totals (Task 2).

---

### Task 1: Core: tokens, settings, masking

**Files:** Create `src/lib/expenseAnalytics/sharing/core.ts`, `supabase/migrations/20261221120000_shared_reports.sql`; test in `scripts/test-expense-analytics.cjs`.

**Interfaces (produces):**
`type ShareMode = "SNAPSHOT" | "LIVE" | "EXECUTIVE"`; `interface ShareSettings { departmentIds: number[]; range: DateRange; defaultRange: DateRange; basis: DateBasis; source: SourceFilter; comparison: ComparisonMode; allowPeriodChange: boolean; grouping: GroupBy; employeeDetail: boolean; descriptions: boolean; receipts: boolean; receiptLinks: boolean; excel: boolean; pdf: boolean; print: boolean }`; `generateToken(): string`; `digestToken(token: string): string`; `defaultExpiry(mode: ShareMode, now: Date): Date | null`; `maskInput(input: ReportInput, settings: ShareSettings): ReportInput`; `sanitizeModel(model: ReportModel, settings: ShareSettings): ReportModel`; `checkRequestedScope(settings, requested: { departmentIds: number[]; range?: DateRange }): boolean`.

- [ ] Failing tests: tokens are 43 chars of `[A-Za-z0-9_-]`, unique, and `digestToken` is 64 hex chars and differs per token; expiry is +7 days (Snapshot/Live), +30 days (Executive); `maskInput` with `employeeDetail:false` turns names into `Employee 1…` consistently and replaces user ids, with `descriptions:false` blanks receipt descriptions; `sanitizeModel` replaces non-empty `imageUrl` with `"[hidden]"` unless `receiptLinks`, and drops `quality`; `checkRequestedScope` is false for a department outside `settings.departmentIds` or dates outside `settings.range`, and true inside.
- [ ] Implement; write the migration (`aic.shared_reports`: `id uuid pk default gen_random_uuid()`, `name`, `mode`, `token_digest text unique not null`, `settings jsonb`, `creator_id text`, `expires_at timestamptz`, `revoked_at timestamptz`, `snapshot jsonb`, `view_count int default 0`, `first_viewed_at`, `last_viewed_at`, the standard audit columns, RLS policy and grants as in `20261128120000_request_log.sql`, audit_stamp trigger, no mirror trigger). Run; PASS. Commit.

### Task 2: Service with in-memory repository

**Files:** Create `src/lib/expenseAnalytics/sharing/service.ts`; test in the harness.

**Interfaces (produces):** `interface ShareRecord { id; name; mode; tokenDigest; settings: ShareSettings; creatorId: string; expiresAt: string | null; revokedAt: string | null; snapshot: ReportModel | null; viewCount: number; firstViewedAt: string | null; lastViewedAt: string | null; createdAt: string }`; `interface ShareRepository { insert(r: ShareRecord): Promise<void>; byDigest(d: string): Promise<ShareRecord | null>; byId(id: string): Promise<ShareRecord | null>; list(creatorId: string | "ALL"): Promise<ShareRecord[]>; update(id: string, patch: Partial<ShareRecord>): Promise<void>; recordView(id: string, at: string): Promise<void> }`; `interface ShareDeps { repo; now(): Date; creatorScope(userId: string): Promise<ExpenseScope | null>; loadInput(): Promise<ReportInput>; today(): string }`; `createShare(deps, creator: { userId: string; scope: ExpenseScope }, args: { name; mode; settings; expiresAt?: string | null | "NONE" }): Promise<{ record: ShareRecord; token: string }>`; `regenerateShare(deps, id, actor): Promise<{ token: string }>`; `extendShare(deps, id, actor, expiresAt: string | null)`; `revokeShare(deps, id, actor)`; `resolveShare(deps, token: string, requested?: { departmentIds?: number[]; range?: DateRange }): Promise<{ ok: true; record: ShareRecord; model: ReportModel } | { ok: false }>`.

- [ ] Failing tests (one fixture creator `u1`, scope `{departmentIds:[1]}`): create stores only the digest (the token is not in the record or JSON); resolve works for the token and fails (`ok:false`) for a made-up token, a revoked link, an expired link (set `now` forward) and the old token after regeneration, with the new one working; creator scope returning `null` → `ok:false`; Live with `requested.departmentIds:[2]` → `ok:false`, dates outside `range` → `ok:false`; the frozen `departmentIds` do not widen when `creatorScope` later returns `"ALL"`; Snapshot after a later approval (mutate the fixture) keeps `summary.totalCentavos` while a Live link changes; `create` refuses a Manager who requests a department outside their scope; view count increments on each `ok`.
- [ ] Implement; PASS. Commit.

### Task 3: Postgres repository and public routes

**Files:** Create `src/lib/expenseAnalytics/sharing/pgRepository.ts`, `src/lib/expenseAnalytics/sharing/runtime.ts` (wires real deps), `src/app/api/shared-reports/[token]/report/route.ts`, `.../export/route.ts`, `.../receipt/[receiptItemId]/route.ts`.

- [ ] `pgRepository.ts` implements `ShareRepository` with `dbQuery` / `withTransaction("share:<id>" or creator id, …)`; `runtime.ts` builds `ShareDeps` (creator scope from the user's current department and position, like `getExpenseScope`, but by user id and `active` required).
- [ ] Report route: parse optional `departments`, `from`, `to`, `basis` (only honoured for EXECUTIVE or `allowPeriodChange`), call `resolveShare`; always the same 404 on failure; returns `{ model, settings: { grouping, excel, pdf, print, receipts, allowPeriodChange, mode, name } }` with the three security headers.
- [ ] Export route: same resolve; 403-as-404 unless `settings.excel`/`settings.pdf`; `selection=current|complete` only; builds Plan B tables from the resolved model.
- [ ] Receipt route: resolves, requires `settings.receipts`, finds the receipt in the resolved model's rows, then streams the Drive file as `/api/images/drive` does (protected `liquidation-return` files stay refused); `no-store`.
- [ ] `npx tsc --noEmit -p .` (only the 3 known `pg` errors) and eslint clean. Commit.

### Task 4: Management routes

**Files:** Create `src/app/api/shared-reports/route.ts` (GET list, POST create), `src/app/api/shared-reports/[id]/route.ts` (PATCH `{ action: "regenerate" | "extend" | "revoke", expiresAt? }`).

- [ ] Authenticated; scope from `getExpenseScope`; list returns own links (all for Superadmin/executive) with status, expiry, view count, timestamps and never a digest or token; POST returns the raw token and the URL once; PATCH `regenerate` returns the new token once. Managers can only act on their own links. Commit.

### Task 5: Public viewer page

**Files:** Create `src/app/share/[token]/page.tsx` (outside `/dashboard`, no auth guard), `src/components/expense-analytics/shared-view.tsx`.

- [ ] Fetch the report route, render `ExpenseSummary` and the grouping tree read-only (no sidebar, no back/internal navigation), show period controls only when allowed, Excel/PDF/Print buttons only when permitted (Print opens the PDF inline), "This link is unavailable" on 404. Add `<meta name="robots" content="noindex,nofollow">` and `referrer: no-referrer` via metadata. Lint and tsc clean. Commit.

### Task 6: Create dialog, Shared Reports page, sidebar

**Files:** Create `src/components/expense-analytics/share-dialog.tsx`, `src/app/dashboard/shared-reports/page.tsx`; modify `src/app/dashboard/expense-analytics/page.tsx`, `src/components/app-sidebar.tsx`.

- [ ] Share dialog on the report page: warning text ("Anyone with this link can view the permitted report. No login, PIN or OTP is required."), name, mode, departments (frozen), permitted range, expiry (7 / 30 days / no expiry), period changes, grouping, employee detail, descriptions, receipts, Excel, PDF, Print; receipts and receipt links default off; shows the link once with a Copy button.
- [ ] Shared Reports page: table with status, mode, expiry, views, last access; actions Preview (opens `/share/<token>` only available right after creation or regeneration, otherwise "Regenerate to preview"), Regenerate (shows the new link once), Extend, Revoke. Sidebar: add "Shared Reports" under Reports. Lint and tsc clean. Commit.

### Task 7: Final check

- [ ] `npm run test:expense-analytics` passes; `git diff main --stat` shows no change to the print document or Sheets writers; the migration file exists and is **not applied**. Hand off with: apply the migration, then smoke-test one link in the browser; name unverified items (routes and pages untested without `pg`).
