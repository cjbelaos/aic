import { NextRequest, NextResponse } from "next/server";
import { isPostgresBackend } from "@/lib/db/postgres";
import { reconcileAll } from "@/lib/mirror/reconcile";
import { runMirrorCycle } from "@/lib/mirror/worker";

/** A cycle plus, in the 2 am hour (Manila), a slice of the nightly reconcile, can take a while. */
export const maxDuration = 300;

/** Google allows about 60 reads a minute per account: one tab a second is safely under it. */
const RECONCILE_PACE_MS = 1100;
/** The nightly reconcile runs in slices on each cron call of its hour; a tab is due again after 20 hours. */
const RECONCILE_STALE_HOURS = 20;
const RECONCILE_BUDGET_MS = 150_000;

/**
 * Vercel cron, every 10 minutes: `Authorization: Bearer $CRON_SECRET`.
 * Writes pending changes to Google Sheets (plan 2026-12-18-sheets-mirror); at 02:00 to 02:59 Manila time it
 * also reconciles the tabs not checked for 20 hours.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isPostgresBackend()) return NextResponse.json({ error: "The Sheets mirror runs only on the PostgreSQL backend." }, { status: 409 });
  const cycle = await runMirrorCycle();
  const manilaHour = (new Date().getUTCHours() + 8) % 24;
  if (manilaHour !== 2 || cycle.skipped) return NextResponse.json({ cycle });
  const reconcile = await reconcileAll(undefined, RECONCILE_PACE_MS, { staleHours: RECONCILE_STALE_HOURS, budgetMs: RECONCILE_BUDGET_MS });
  return NextResponse.json({ cycle, reconcile });
}
