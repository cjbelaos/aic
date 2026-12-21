"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw, ScanSearch, Search } from "lucide-react";
import { toast } from "sonner";

import { useDashboardPageTitle } from "@/components/dashboard-page-title";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface ReconcileResult { compared: number; missing: number; extra: number; changed: number; moved: number; fixed: boolean; dryRun?: boolean; error?: string }
interface TabStatus {
  tab: string; workbook: string; pending: number; lastSyncAt: string | null; lastError: string | null;
  attempts: number; nextAttemptAt: string | null; lastReconcileAt: string | null; lastReconcile: ReconcileResult | null;
}
type View = "all" | "pending" | "errors";

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Never";

function reconcileText(r: ReconcileResult | null) {
  if (!r) return "";
  if (r.error) return r.error;
  const found = r.missing + r.extra + r.changed;
  return found === 0 ? `${r.compared} rows match` : `${r.compared} rows: fixed ${r.changed} changed, ${r.missing} missing, ${r.extra} extra`;
}

export default function MirrorStatusClient() {
  useDashboardPageTitle("Sheets Mirror");
  const [tabs, setTabs] = useState<TabStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<View>("all");

  const [reload, setReload] = useState(0);
  const load = useCallback(async () => { setReload((n) => n + 1); }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/admin/mirror", { cache: "no-store" });
        const data = (await response.json()) as { tabs?: TabStatus[]; error?: string };
        if (!response.ok) throw new Error(data.error ?? "Could not load the mirror status.");
        if (!cancelled) setTabs(data.tabs ?? []);
      } catch (error) {
        if (!cancelled) toast.error(error instanceof Error ? error.message : "Could not load the mirror status.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [reload]);

  async function act(action: "run" | "check" | "reconcile", tab?: string, force = false) {
    setBusy(`${action}:${tab ?? "all"}`);
    try {
      const response = await fetch("/api/admin/mirror", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, tab, force }) });
      const data = (await response.json()) as { error?: string } & Record<string, ReconcileResult>;
      if (!response.ok) throw new Error(data.error ?? "The mirror could not run.");
      if (action === "check") {
        const results = Object.values(data).filter((r): r is ReconcileResult => typeof r === "object" && r !== null && "compared" in r);
        const differing = results.filter((r) => r.missing + r.extra + r.changed > 0 || r.error).length;
        toast.success(`Check finished: nothing was changed. ${differing} of ${results.length} tabs differ from the Sheet.`);
      } else toast.success(action === "run" ? "Sync finished." : "Reconcile finished.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The mirror could not run.");
    } finally {
      setBusy(null);
      await load();
    }
  }

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return tabs.filter((t) => (!term || t.tab.toLowerCase().includes(term))
      && (view === "all" || (view === "pending" ? t.pending > 0 : Boolean(t.lastError) || Boolean(t.lastReconcile?.error))));
  }, [tabs, search, view]);
  const totals = useMemo(() => ({
    pending: tabs.reduce((n, t) => n + t.pending, 0),
    errors: tabs.filter((t) => t.lastError || t.lastReconcile?.error).length,
  }), [tabs]);

  const viewButton = (value: View, label: string) => (
    <Button size="xs" variant={view === value ? "default" : "outline"} onClick={() => setView(value)}>{label}</Button>
  );

  return (
    <div className="space-y-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-muted-foreground">
          Google Sheets is a read-only copy of the database, updated about every 10 minutes. {totals.pending} waiting, {totals.errors} with errors.
        </p>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {viewButton("all", "All")}
          {viewButton("pending", "Waiting")}
          {viewButton("errors", "Errors")}
          {(search || view !== "all") && <Button size="xs" variant="ghost" onClick={() => { setSearch(""); setView("all"); }}>Clear filters</Button>}
          <Button size="xs" variant="outline" disabled={busy !== null} onClick={() => act("run")}>
            {busy === "run:all" ? <Loader2 className="animate-spin" /> : <RefreshCw />} Run now
          </Button>
          <Button size="xs" variant="outline" disabled={busy !== null} onClick={() => act("check")}>
            {busy === "check:all" ? <Loader2 className="animate-spin" /> : <ScanSearch />} Check all
          </Button>
          <Button size="xs" variant="outline" disabled={busy !== null} onClick={() => act("reconcile")}>
            {busy === "reconcile:all" ? <Loader2 className="animate-spin" /> : <ScanSearch />} Reconcile all
          </Button>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-6 w-48 pl-6 text-xs" placeholder="Search..." value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border/70 bg-card p-4 shadow-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Tab</TableHead>
            <TableHead>Workbook</TableHead>
            <TableHead className="text-right">Waiting</TableHead>
            <TableHead>Last sync</TableHead>
            <TableHead>Last error</TableHead>
            <TableHead>Last reconcile</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground">Loading...</TableCell></TableRow>
          ) : shown.length === 0 ? (
            <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground">Nothing to show.</TableCell></TableRow>
          ) : shown.map((t) => (
            <TableRow key={t.tab}>
              <TableCell className="font-medium">{t.tab}</TableCell>
              <TableCell className="text-muted-foreground">{t.workbook}</TableCell>
              <TableCell className="text-right tabular-nums">{t.pending}</TableCell>
              <TableCell>{when(t.lastSyncAt)}</TableCell>
              <TableCell className="max-w-72 truncate text-destructive" title={t.lastError ?? undefined}>
                {t.lastError ? `${t.lastError}${t.nextAttemptAt ? ` (retry ${when(t.nextAttemptAt)})` : ""}` : ""}
              </TableCell>
              <TableCell className="max-w-72 truncate" title={reconcileText(t.lastReconcile)}>
                {t.lastReconcileAt ? `${when(t.lastReconcileAt)}: ${reconcileText(t.lastReconcile)}` : "Never"}
              </TableCell>
              <TableCell className="space-x-1 text-right">
                <Button size="xs" variant="ghost" disabled={busy !== null} onClick={() => act("run", t.tab)}>
                  {busy === `run:${t.tab}` ? <Loader2 className="animate-spin" /> : "Run now"}
                </Button>
                {t.workbook !== "trackers" && (
                  <>
                    <Button size="xs" variant="ghost" disabled={busy !== null} onClick={() => act("check", t.tab)}>
                      {busy === `check:${t.tab}` ? <Loader2 className="animate-spin" /> : "Check"}
                    </Button>
                    <Button size="xs" variant="ghost" disabled={busy !== null} onClick={() => act("reconcile", t.tab)}>
                      {busy === `reconcile:${t.tab}` ? <Loader2 className="animate-spin" /> : "Reconcile"}
                    </Button>
                    {t.lastReconcile?.error?.includes("not deleted") && (
                      <Button size="xs" variant="ghost" disabled={busy !== null} onClick={() => { if (window.confirm(`Delete the ${t.lastReconcile?.extra} extra rows on ${t.tab}? They are not in the database.`)) void act("reconcile", t.tab, true); }}>
                        Force
                      </Button>
                    )}
                  </>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      </div>
    </div>
  );
}
