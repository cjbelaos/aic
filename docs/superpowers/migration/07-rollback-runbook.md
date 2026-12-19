# Rollback runbook: Supabase back to Google Sheets

Applies to the cutover of `migration/supabase`. Production stays a Sheets-mode deployment until the switch; the mirror keeps the live Sheets filled from Supabase (one way, about every 10 minutes, GitHub Actions `mirror.yml`).

## Before cutover (so rollback is possible)

1. Keep the last Sheets-mode production deployment in Vercel; note its deployment URL. Do not delete it.
2. Take the final import, seed the row map, clear `aic.mirror_dirty`, and reconcile to zero differences (admin mirror page, Check all, then Reconcile).
3. Make the live Sheets read-only for staff. The mirror overwrites hand edits; any edit made on a Sheet after the switch is lost.
4. Set up a daily `pg_dump` (the Supabase free plan has no backups) and a keep-alive.
5. Never run a `test:*` suite against the production database (it resets row maps and queues).

## Case A: problem found before writes reopen

Nothing new exists in Supabase. Redeploy the saved Sheets-mode deployment (or unset `DATA_BACKEND` and redeploy), leave the Sheets as they are, reopen. Nothing is lost.

## Case B: problem found after staff have worked on Supabase

1. Pause writes (announce a stop). Note the time.
2. Let the mirror drain: open the admin mirror page and wait until the queue is empty and the last run has no error (or press Run now). Up to about 10 minutes of work may otherwise be missing from the Sheets.
3. Run Check all (writes nothing), then Reconcile until the result is zero differences. Tabs that stop at more than 50 extra rows need Force; the DR item orphan rows are kept on purpose.
4. Disable the schedule: remove the repository variable `MIRROR_URL` (the workflow does nothing without it).
5. Switch the app: redeploy the saved Sheets-mode deployment, or unset `DATA_BACKEND` and `DATABASE_URL` and redeploy. Confirm the Vercel Production deployment is the Sheets-mode one.
6. Verify: open DR, Service Invoices, Quotations; compare a record created after cutover against what Supabase holds; check the three trackers.
7. Reopen writes. Make the Sheets editable again for the app only.
8. Keep the Supabase database as it is for investigation. Do not re-import over it.

## What does not follow a rollback

- The 9 hand-typed proforma tracker rows are never overwritten (accepted).
- The separate FTI and Newflow workbooks are not mirrored. FTI data in the Database workbook tabs is mirrored.
- Files in Drive written after the switch stay where they are; the Sheets rows point to them.
- A record deleted in the app is deleted from the Sheet by the mirror; recover it from the Supabase database or the dump, not the Sheet.
- Hand edits on a Sheet after cutover (before rollback) were overwritten or are missing.

## Rollback trial already done

On the copies: a snapshot of the reconciled copy read the Sheets-mode way compared with Supabase (`test-lookup-parity`): identical, except the contact id `cont_25`, now `cont_25~r26` at the end of its tab. See `06-mirror-inventory.md`.
