"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { PageLoader } from "@/components/ui/logo-loader";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface Link {
  id: string; name: string; mode: "SNAPSHOT" | "LIVE" | "EXECUTIVE"; status: "ACTIVE" | "EXPIRED" | "REVOKED";
  expiresAt: string | null; createdAt: string; viewCount: number; firstViewedAt: string | null; lastViewedAt: string | null;
}
const when = (v: string | null) => (v ? new Date(v).toLocaleString("en-PH", { timeZone: "Asia/Manila" }) : "—");
const STATUS = { ACTIVE: ["success", "Active"], EXPIRED: ["secondary", "Expired"], REVOKED: ["destructive", "Revoked"] } as const;
const MODE = { SNAPSHOT: "Snapshot", LIVE: "Live report", EXECUTIVE: "Executive dashboard" } as const;

export default function Page() {
  const [links, setLinks] = useState<Link[] | null>(null);
  const [denied, setDenied] = useState(false);
  const [revoking, setRevoking] = useState<Link | null>(null);
  const [regenerating, setRegenerating] = useState<Link | null>(null);
  const [failed, setFailed] = useState(false);
  const [fresh, setFresh] = useState<{ id: string; url: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/shared-reports", { cache: "no-store" });
      if (res.status === 403) { setDenied(true); return; }
      if (!res.ok) throw new Error("load");
      setLinks(((await res.json()) as { links: Link[] }).links);
      setFailed(false);
    } catch {
      setFailed(true);
      toast.error("Could not load shared reports.");
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function act(id: string, body: object, done: string) {
    let res: Response;
    try {
      res = await fetch(`/api/shared-reports/manage/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      toast.error("Could not reach the server. Nothing was changed.");
      return;
    }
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
  if (!links && failed) return (
    <div role="alert" className="mx-auto max-w-sm space-y-3 py-12 text-center text-[11px]">
      <p className="text-muted-foreground">Shared reports could not be loaded. Check your connection and try again.</p>
      <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
    </div>
  );
  if (!links) return <PageLoader label="Loading shared reports…" />;

  return (
    <div className="space-y-3 p-4">
      <div>
        <h1 className="text-lg font-semibold">Shared Reports</h1>
        <p className="text-[11px] text-muted-foreground">Create links from Expense Analytics → Share. View counts do not establish who viewed a report.</p>
      </div>
      {failed && (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-[11px]">
          <span>Could not refresh the list. Showing the last loaded version.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
        </div>
      )}
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader><TableRow>
            {["Name", "Type", "Status", "Expires", "Views", "First access", "Last access", ""].map((h) => <TableHead key={h || "actions"} className={`text-[10px] ${h === "First access" ? "hidden md:table-cell" : ""}`}>{h || <span className="sr-only">Actions</span>}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>
            {links.length === 0 && <TableRow><TableCell colSpan={8} className="text-[11px] text-muted-foreground">No shared reports yet. Open Expense Analytics and choose Share to create one.</TableCell></TableRow>}
            {links.map((l) => (
              <TableRow key={l.id}>
                <TableCell className="text-[11px]">{l.name}</TableCell>
                <TableCell className="text-[11px]">{MODE[l.mode]}</TableCell>
                <TableCell className="text-[11px]"><Badge variant={STATUS[l.status][0]}>{STATUS[l.status][1]}</Badge></TableCell>
                <TableCell className="text-[11px]">{l.expiresAt ? when(l.expiresAt) : "No expiry"}</TableCell>
                <TableCell className="text-[11px] tabular-nums">{l.viewCount}</TableCell>
                <TableCell className="hidden text-[11px] md:table-cell">{when(l.firstViewedAt)}</TableCell>
                <TableCell className="text-[11px]">{when(l.lastViewedAt)}</TableCell>
                <TableCell className="space-x-1 whitespace-nowrap">
                  {l.status !== "REVOKED" && <>
                    <Button size="sm" variant="outline" onClick={() => setRegenerating(l)}>Regenerate</Button>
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
            <AlertDialogAction className={buttonVariants({ variant: "destructive" })} onClick={() => { if (revoking) void act(revoking.id, { action: "revoke" }, "Link revoked."); setRevoking(null); }}>Revoke</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={regenerating !== null} onOpenChange={(o) => !o && setRegenerating(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Regenerate this link?</AlertDialogTitle>
            <AlertDialogDescription>
              &ldquo;{regenerating?.name}&rdquo; gets a new link. The current link stops working immediately, so anyone using it loses access until you send them the new one.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep current link</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (regenerating) void act(regenerating.id, { action: "regenerate" }, "New link created. The old link no longer works."); setRegenerating(null); }}>Regenerate</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={fresh !== null} onOpenChange={(o) => !o && setFresh(null)}>
        <DialogContent className="max-w-lg text-[11px]">
          <DialogHeader>
            <DialogTitle>New link ready</DialogTitle>
            <DialogDescription className="text-[11px]">Copy it now. It is shown only once. The previous link no longer works.</DialogDescription>
          </DialogHeader>
          <Input readOnly aria-label="New shared report link" value={fresh?.url ?? ""} className="h-8 text-[11px]" onFocus={(e) => e.currentTarget.select()} />
          <DialogFooter>
            <Button size="sm" variant="outline" asChild><a href={fresh?.url} target="_blank" rel="noreferrer noopener">Preview</a></Button>
            <Button size="sm" onClick={() => { if (fresh) void navigator.clipboard.writeText(fresh.url); toast.success("Link copied."); }}><Copy className="mr-1 size-3.5" />Copy</Button>
            <Button size="sm" variant="ghost" onClick={() => setFresh(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <p className="text-[11px] text-muted-foreground">Links are shown only when created or regenerated. If one is lost, Regenerate issues a new link and ends the old one.</p>
    </div>
  );
}
