# Supabase to Google Sheets mirror: design

Date: 2026-12-18. Branch: `migration/supabase`. Status: awaiting Chris's approval.

## Intent and why

After cutover, Supabase (PostgreSQL) is the only place the app reads and writes. Google Sheets stays as a complete, read-only copy of every record. Chris's reasons, in his words: the Sheets read quota is the pain today; the Sheet is a backup and safety net; accounting reads it and some formulas and IMPORTRANGE depend on it; it is a temporary comfort until he trusts Supabase; and "walang makalagpas": nothing may be missed.

The mirror is not what removes the quota problem. Moving the app to Supabase does that (0 Sheets calls when a page opens). The mirror is what makes that move safe, so it is built first and cutover follows.

## Goals

1. Every committed change to a mirrored record reaches its Sheet, in the exact format and place the Sheets-based app wrote it.
2. At most 5 to 15 minutes behind the app.
3. Self-healing: any difference between Supabase and the Sheet is found and corrected from Supabase, without a person.
4. Rollback: the mirror is faithful enough (same rows, same row positions, same IDs, same text formats) that the Sheets-based `main` build could run again on the mirrored files.
5. An admin page in the app shows the state: last sync per tab, pending count, errors.
6. Stays well inside Google's write limits by batching.

## Non-goals and anti-goals

- Not two-way. Nobody edits mirrored tabs by hand (Chris confirmed there are no manual edits to keep). Hand edits are overwritten by the reconcile.
- Not a way to read from Sheets. The app never reads the mirror.
- Anti-goal: a mirror that looks fine but silently misses a table, row or cell. A design that depends on every writer remembering to enqueue something fails this.
- Anti-goal: touching live Sheets before it has been rehearsed on copies.
- Not mirrored: tabs left on Sheets as they are today (ScheduleCalendar, ReceiptItems_Accounting formula tab, the three PDF template tabs, Config). The mirror neither writes nor deletes in them.
- Drive files (PDFs, scans) are out of scope; Drive links are just cell values.

## Scope: what is mirrored

All of these, into the same files they have today (cutover decision below):

- Database workbook: the 80 imported tabs (the importer's `schema-map.mjs` list).
- The trackers: accounting tracker, Sales Order tracker, Service Invoice tracker, Proforma tracker. They have formula columns the mirror must not overwrite.
- Client Directory (the source of the accounting tracker's IMPORTRANGE).
- FTI workbook and Newflow workbook.

## Constraints

- Production Sheets is live until cutover. All build and testing happens against copies of those files, named in environment variables, never the live IDs. `protectLiveSheets` (refuses all Sheets writes on staging) stays; the mirror is the one sanctioned writer and may write only to files named in mirror environment variables.
- Google Sheets write limits: write requests per minute per user and per project are limited, and a workbook has a cell cap. The design batches many rows into one `batchUpdate` per tab per cycle.
- Supabase free tier pauses after a week without activity and has no backups. The mirror does not fix that; the Sheet becomes a rough backup. Pro is a go-live decision, separate from this work.
- Row positions matter. `comp_<row>` company IDs and several writers locate rows by position, so rollback needs the same positions.
- Formats: each cell must be the text the Sheets API gave the app. `sheetColumns.generated.ts` already holds the SQL that renders each header's value this way (and the clock used for timestamps); the mirror reuses it.

## Approaches considered

- **A. Outbox job per save.** Every writer enqueues a mirror job. Familiar (the PDF and tracker jobs work like this) and quick, but about 52 files write through the database layer. Anything missed is missed forever. Rejected: fails "walang makalagpas".
- **B. Database triggers plus reconcile (chosen).** Each mirrored table gets a trigger that records the changed key in the same transaction. A worker renders and writes the changed rows in batches. A nightly full comparison repairs anything else. Chosen by Chris. Coverage lives in the database, so no app code path can bypass it.
- **C. Full rewrite of every tab each cycle.** Simplest and complete by construction, but heavy per cycle, destroys formula columns and row positions, and does not suit the trackers. Rejected.

## Design (approach B)

### Capture

- A new table `aic.mirror_dirty (tab, pk, op, changed_at)` with one row per (tab, pk) pending.
- A trigger on every mirrored table inserts or refreshes that row for insert, update and delete, in the same transaction as the save. If the save rolls back, so does the note.
- A coverage test fails the build if any table listed in the mirror's tab list lacks the trigger, and if a table in `schema-map.mjs` is neither mirrored nor on the explicit skip list. This is what enforces "walang makalagpas" for future tables.

### Row positions

- A table `aic.mirror_rows (tab, pk, row_number)` holds where each record sits in its Sheet. Seeded from the import (`source_row`) and from a one-time read of each live tab.
- A new record is appended at the end. A deleted record's row is deleted and the rows below shift (Chris's choice, same as the app does on Sheets today); `mirror_rows` is renumbered in the same step.
- Reading a tab (one request per tab) is used only to verify positions, not on every cycle.

### Worker

- A scheduled job (Vercel cron or the existing `/api/jobs/side-effects` runner) every 5 to 15 minutes. Chris chose 5 to 15; the default is 10 minutes (my call).
- Per cycle, per tab: take pending keys with a lock (`skip locked`, as the outbox does), render the rows with the generated SQL, send one batch of updates, appends and row deletions, then clear the keys it wrote. A failure leaves the keys pending and retries with growing delay, as the outbox does.
- Order within a cycle: updates and appends first, deletions last and from the bottom up, so row numbers stay valid inside the batch.

### Trackers

- Tracker rows are not one-table-per-tab. The existing tracker sync code (Sales Order, Service Invoice, Proforma, accounting) already builds the exact tracker rows and knows its formula columns. The worker calls that code for the invoices, orders and proformas that changed. It writes only the columns the app owns and never a formula column.
- First task of the plan: map every tracker's formula columns by reading the live files (read-only), and record them as the explicit "app does not write" list.

### Reconcile and repair

- Nightly (and on demand from the admin page): for each tab, read it once, render the expected rows from Supabase, compare cell by cell. Differences are corrected by writing the Supabase value, including rows missing from the Sheet, extra rows in the Sheet, and moved rows.
- A summary (tab, rows compared, differences found, differences fixed) is stored and shown on the admin page.

### Admin page

- An admin-only page in the app: per tab, last successful sync, pending count, last error, last reconcile result, and a button to run a reconcile now. This is Chris's chosen place to watch status; no email or phone alerts (my call: add later if wanted).

### Rehearsal and cutover

- Build and test against copies of every file. The real files are not touched until a rehearsal on copies passes: a full seed, edits in the app, deletes, a reconcile with zero differences, and a rollback trial (run the Sheets-based build on the mirrored copy and compare).
- At cutover the mirror writes to the same live files, keeping their IDs so IMPORTRANGE and links keep working (Chris's choice). The final import and the mirror seed happen together just before switching.

## Decided by Chris

- Sheet use after cutover: backup, accounting reads and formulas, temporary comfort.
- No manual edits on the Sheet; whole mirror is read-only.
- 5 to 15 minutes behind is fine; automatic repair wanted; status on an admin page.
- Scope: Database workbook, trackers, Client Directory, FTI and Newflow.
- Deleted record: delete the Sheet row.
- Trackers have formula columns the mirror must avoid.
- Same live files at cutover, rehearsed on copies first.
- Rollback to Sheets must be possible.
- Tabs outside the migration stay on Sheets, untouched.
- Build the mirror first, then cut over.

## My calls (Chris can change them)

- Approach B, as he chose.
- 10-minute cycle; nightly reconcile.
- Status on the admin page only; no email or phone alerts for now.
- One `mirror_rows` table for positions rather than reading the tab each cycle.
- The Users tab, including password hashes, is mirrored because the live Users sheet holds them today and rollback needs them. Access to the files is unchanged.

## Left to the builder

- Exact list of formula columns per tracker (first task).
- Whether the cron runs on Vercel or inside the existing job runner.
- Batch size per tab, tuned against the real quota during rehearsal.
- How to seed `mirror_rows` for tabs whose live row order differs from `source_row` (verify against a fresh read).
- How the FTI and Newflow workbooks are laid out, since they are not in the Database workbook importer.
- Handling of tabs that hold a grid layout (`special: "grid"` in the schema map) rather than one record per row.

## Risks

- A tracker layout nobody remembers (hidden formula or conditional formats) could be overwritten. Mitigation: the read-only mapping task and the rehearsal on copies.
- Row shifts from deletes make a stale reader (an open IMPORTRANGE) briefly show wrong data. Accepted; same as today.
- The Sheets quota can still be hit by the mirror if a bulk change touches thousands of rows. Mitigation: batching, capped batch size, retry with delay; a bulk rename (hundreds of rows) is spread across cycles.
- Free tier pause stops the mirror until the project is restored. Mitigation: daily keep-alive, or Pro at go-live.
