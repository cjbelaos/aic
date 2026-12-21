"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { PageLoader } from "@/components/ui/logo-loader";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface Link {
  id: string; name: string; mode: "SNAPSHOT" | "LIVE" | "EXECUTIVE"; status: "ACTIVE" | "EXPIRED" | "REVOKED";
  expiresAt: string | null; createdAt: string; viewCount: number; firstViewedAt: string | null; lastViewedAt: string | null;
}
const when = (v: string | null) => (v ? new Date(v).toLocaleString("en-PH", { timeZone: "Asia/Manila" }) : "—");
const MODE = { SNAPSHOT: "Snapshot", LIVE: "Live report", EXECUTIVE: "Executive dashboard" } as const;

export default function Page() {
  const [links, setLinks] = useState<Link[] | null>(null);
  const [denied, setDenied] = useState(false);
  const [revoking, setRevoking] = useState<Link | null>(null);
  const [fresh, setFresh] = useState<{ id: string; url: string } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/shared-reports", { cache: "no-store" });
    if (res.status === 403) { setDenied(true); return; }
    if (!res.ok) { toast.error("Could not load shared reports."); return; }
    setLinks(((await res.json()) as { links: Link[] }).links);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function act(id: string, body: object, done: string) {
    const res = await fetch(`/api/shared-reports/manage/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(out.error ?? "That did not work."); return; }
    if (out.url) setFresh({ id, url: out.url });
    toast.success(done);
    void load();
  }

  const extend = (l: Link) => {
    const days = l.mode === "EXECUTIVE" ? 30 : 7;
    void act(l.id, { action: "extend", expiresAt: new Date(Math.max(Date.now(), l.expiresAt ? Date.parse(l.expiresAt) : 0) + days * 86_400_000).toISOString() }, `Extended by ${days} days.`);
  };

  if (denied) return <div className="py-12 text-center text-muted-foreground">You do not have access to Shared Reports.</div>;
  if (!links) return <PageLoader label="Loading shared reports…" />;

  return (
    <div className="space-y-3 p-4">
      <div>
        <h1 className="text-lg font-semibold">Shared Reports</h1>
        <p className="text-[11px] text-muted-foreground">Create links from Expense Analytics → Share. View counts do not establish who viewed a report.</p>
      </div>
      {fresh && (
        <div className="rounded-md border bg-card p-3 text-[11px]">
          <p>New link (shown once): <a className="text-primary underline" href={fresh.url} target="_blank" rel="noreferrer noopener">{fresh.url}</a></p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => { void navigator.clipboard.writeText(fresh.url); toast.success("Link copied."); }}>Copy</Button>
            <Button size="sm" variant="ghost" onClick={() => setFresh(null)}>Dismiss</Button>
          </div>
        </div>
      )}
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader><TableRow>
            {["Name", "Type", "Status", "Expires", "Views", "First access", "Last access", ""].map((h) => <TableHead key={h} className="text-[10px]">{h}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>
            {links.length === 0 && <TableRow><TableCell colSpan={8} className="text-[11px] text-muted-foreground">No shared reports yet.</TableCell></TableRow>}
            {links.map((l) => (
              <TableRow key={l.id}>
                <TableCell className="text-[11px]">{l.name}</TableCell>
                <TableCell className="text-[11px]">{MODE[l.mode]}</TableCell>
                <TableCell className="text-[11px]">{l.status === "ACTIVE" ? "Active" : l.status === "EXPIRED" ? "Expired" : "Revoked"}</TableCell>
                <TableCell className="text-[11px]">{l.expiresAt ? when(l.expiresAt) : "No expiry"}</TableCell>
                <TableCell className="text-[11px] tabular-nums">{l.viewCount}</TableCell>
                <TableCell className="text-[11px]">{when(l.firstViewedAt)}</TableCell>
                <TableCell className="text-[11px]">{when(l.lastViewedAt)}</TableCell>
                <TableCell className="space-x-1 whitespace-nowrap">
                  {l.status !== "REVOKED" && <>
                    <Button size="sm" variant="outline" onClick={() => act(l.id, { action: "regenerate" }, "New link created. The old link no longer works.")}>Regenerate</Button>
                    <Button size="sm" variant="outline" onClick={() => extend(l)}>Extend</Button>
                    <Button size="sm" variant="outline" onClick={() => setRevoking(l)}>Revoke</Button>
                  </>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <AlertDialog open={revoking !== null} onOpenChange={(o) => !o && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke this link?</AlertDialogTitle>
            <AlertDialogDescription>&ldquo;{revoking?.name}&rdquo; stops working immediately. Files already downloaded cannot be recalled.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (revoking) void act(revoking.id, { action: "revoke" }, "Link revoked."); setRevoking(null); }}>Revoke</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <p className="text-[11px] text-muted-foreground">Preview: use Regenerate to get a fresh link, then open it. Links are shown only when created or regenerated.</p>
    </div>
  );
}
