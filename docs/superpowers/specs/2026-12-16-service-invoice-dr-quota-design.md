# Service Invoice from a DR: survive the Google Sheets read limit

Status: awaiting approval

## Intent

Creating a Service Invoice from a Delivery Receipt should just work. Today, when
Google Sheets refuses reads ("Read requests per minute per user"), the form opens
half-loaded and the user has to go back to the DR and start again.

Worse, the DR and company lists return an empty list when they fail. The PMS
contract check is then skipped, the stored DR prefill is discarded, and a PMS
release (seen on DR #4183) opens as a Regular invoice.

## Goals

- The DR-to-invoice form loads with far fewer Sheets reads.
- A temporary limit causes a slower load, not an error.
- If loading still fails, the user recovers on the same screen.
- A PMS release opens as PMS contract billing with the service fee filled in and
  the DR linked.

## Not doing

- Reorganising or batching reads across the app.
- Raising the Google quota (worth doing separately in Cloud console; no code).
- Retrying writes.

## Never

- Open a Regular invoice because data needed for the PMS check failed to load.
- Create a duplicate invoice or row through a retry.
- Use a reused (cached) read to decide where or what to write.

## Approaches

| | Change | Trade-off |
|---|---|---|
| A | The form loads each list once | Small; other users can still exhaust the shared limit |
| **B (chosen)** | A, plus server reuse of recent reads and retry on the limit | Data can be a few seconds old; busy minutes are slower |
| C | B, plus reorganised/batched reads everywhere | Lowest usage; much larger change and retest |

## Design

**Form (`service-invoices-client.tsx`)**
- Load DRs, companies, contracts and releases once per form opening and share the
  result between the parts that need it.
- These loads must report failure, not return an empty list. Change this for the
  invoice screen only; other screens keep their behaviour.
- Keep the stored DR prefill until the whole prefill has succeeded.
- On failure: keep DR linked and anything already typed, show one "Try again"
  button that reloads every failed list (including users and Sales Orders) and
  re-runs the PMS check, and disable Finalize and Save as Draft until it succeeds.

**Server: reuse**
- The read-only list and invoice-preview endpoints share identical reads already
  in progress and reuse results for about 10 seconds.
- Save paths always read fresh.
- "Try again" reads fresh. Saving data clears the reused copy on that server
  instance; other instances can lag by up to the 10 seconds.

**Server: retry**
- Sheets reads that hit the limit wait and retry with increasing delays, up to
  about 30 seconds in total, then fail with a plain message: "Google Sheets is
  busy. Wait a minute, then try again."
- Writes are never retried.

## Left to the builder

- Exact delays and where the reuse and retry helpers live.
- Confirm the hosting function time limit allows a 30-second wait; shorten if not.

## Checks

- Automated: retry applies to reads only; simultaneous identical reads become one;
  a failed DR or company load never yields a Regular-invoice prefill.
- Manual: from a PMS DR, the form opens as PMS contract; with a forced quota
  error, the form recovers with "Try again" without leaving the page.
- Count Sheets reads for one DR-to-form opening before and after.
