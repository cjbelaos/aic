import { after } from "next/server";
import { inMirrorWindow } from "@/lib/googleSheets";
import { runMirrorCycle } from "@/lib/mirror/worker";

/**
 * Realtime Sheets mirror: after a save commits, the app runs one mirror cycle itself instead of waiting for the
 * 10-minute GitHub schedule (which stays as the safety net and as the retry for anything that fails here).
 *
 * Saves that arrive within DEBOUNCE_MS share one cycle. A cycle that finds another one running (the mirror holds
 * one lock) tries again a few times, so a save made during a running cycle is not left for the schedule.
 */
const DEBOUNCE_MS = 1500;
const RETRY_MS = 3000;
const RETRIES = 4;
/** Kept under what a serverless request may still run after its response; the schedule finishes the rest. */
const BUDGET_MS = 20_000;

let pending = false;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function enabled(): boolean {
  return process.env.DATA_BACKEND === "postgres" && Boolean((process.env.MIRROR_SPREADSHEET_IDS ?? "").trim()) && !inMirrorWindow();
}

async function runSoon(): Promise<void> {
  await sleep(DEBOUNCE_MS);
  pending = false; // a save from here on starts a new cycle
  try {
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      const report = await runMirrorCycle({ budgetMs: BUDGET_MS });
      if (!report.skipped) return;
      await sleep(RETRY_MS);
    }
  } catch (error) {
    console.error("Realtime Sheets mirror failed; the schedule will retry:", error);
  }
}

/** Called after a save commits. Never throws and never slows the save: the work runs after the response. */
export function kickMirror(): void {
  if (pending || !enabled()) return;
  pending = true;
  try {
    after(runSoon);
  } catch {
    pending = false; // not inside a request (a script or a test): nothing to schedule
  }
}
