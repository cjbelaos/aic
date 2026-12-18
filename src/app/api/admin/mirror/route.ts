import { NextResponse } from "next/server";
import { isAdminUser, requireAuthenticatedSession } from "@/lib/auth/session";
import { isPostgresBackend } from "@/lib/db/postgres";
import { mirrorTabs } from "@/lib/mirror/registry";
import { reconcileAll, reconcileTab } from "@/lib/mirror/reconcile";
import { readMirrorStatus } from "@/lib/mirror/status";
import { runMirrorCycle } from "@/lib/mirror/worker";

export const maxDuration = 300;

async function requireAdmin() {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  if (!isAdminUser(session)) return NextResponse.json({ error: "Forbidden. Admin access required." }, { status: 403 });
  return null;
}

/** Per-tab state of the Sheets mirror: pending changes, last sync, last error, last reconcile. */
export async function GET() {
  const denied = await requireAdmin();
  if (denied) return denied;
  if (!isPostgresBackend()) return NextResponse.json({ error: "The Sheets mirror runs only on the PostgreSQL backend." }, { status: 409 });
  return NextResponse.json(await readMirrorStatus());
}

/**
 * `run`: write pending changes now (ignoring any retry delay). `check`: compare with the Sheet and report, writing nothing.
 * `reconcile`: compare and repair; a large number of extra rows is kept unless `force` is true. `tab` limits any of them to one tab.
 */
export async function POST(request: Request) {
  const denied = await requireAdmin();
  if (denied) return denied;
  if (!isPostgresBackend()) return NextResponse.json({ error: "The Sheets mirror runs only on the PostgreSQL backend." }, { status: 409 });
  const body = (await request.json().catch(() => null)) as { action?: unknown; tab?: unknown; force?: unknown } | null;
  const action = body?.action;
  const tab = typeof body?.tab === "string" && body.tab ? body.tab : undefined;
  if (action !== "run" && action !== "reconcile" && action !== "check") return NextResponse.json({ error: "action must be run, check or reconcile." }, { status: 400 });
  const options = { dryRun: action === "check", force: body?.force === true };
  const tracker = tab?.startsWith("Tracker:");
  if (tab && !tracker && !mirrorTabs().some((t) => t.tab === tab)) return NextResponse.json({ error: `"${tab}" is not a mirrored tab.` }, { status: 400 });
  try {
    if (action === "run") return NextResponse.json(await runMirrorCycle({ tabs: tab ? [tab] : undefined, force: true }));
    if (tracker) return NextResponse.json({ error: "Trackers are repaired by Run now, not reconcile." }, { status: 400 });
    return NextResponse.json(tab ? { [tab]: await reconcileTab(tab, undefined, options) } : await reconcileAll(undefined, 1100, { budgetMs: 200_000, ...options }));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The mirror could not run." }, { status: 502 });
  }
}
