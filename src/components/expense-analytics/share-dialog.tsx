"use client";

import { useState } from "react";
import { Share2, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FilterMultiSelect } from "@/components/ui/filter-multi-select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ShareMode, ShareSettings } from "@/lib/expenseAnalytics/sharing/core";
import type { GroupBy } from "@/lib/expenseAnalytics/types";
import type { ExpenseQuery } from "./query";

type Dept = { departmentId: number; departmentName: string };
const MODE_HELP: Record<ShareMode, string> = {
  SNAPSHOT: "Freezes today's figures. Later approvals do not change it.",
  LIVE: "Refreshes each time it is opened, within the filters you set here.",
  EXECUTIVE: "A reusable live link; viewers can change the period inside the range you permit.",
};

export function ShareDialog({ query, departments }: { query: ExpenseQuery; departments: Dept[] }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [mode, setMode] = useState<ShareMode>("SNAPSHOT");
  const [depts, setDepts] = useState<string[]>([]);
  const [range, setRange] = useState({ from: query.from, to: query.to });
  const [expiry, setExpiry] = useState<"default" | "none">("default");
  const [grouping, setGrouping] = useState<GroupBy>("EMPLOYEE");
  const [flags, setFlags] = useState({ employeeDetail: true, descriptions: true, receipts: false, receiptLinks: false, excel: true, pdf: true, print: true, allowPeriodChange: false });
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const flag = (k: keyof typeof flags) => (c: boolean | "indeterminate") => setFlags((f) => ({ ...f, [k]: c === true }));

  function reset(next: boolean) {
    setOpen(next);
    if (next) {
      setUrl(null);
      setRange({ from: query.from, to: query.to });
      setDepts(query.departments);
    }
  }

  async function create() {
    const chosen = (depts.length ? depts : departments.map((d) => String(d.departmentId))).map(Number);
    const settings: ShareSettings = {
      departmentIds: chosen, range, defaultRange: { from: query.from, to: query.to }, basis: query.basis, source: query.source,
      comparison: query.comparison === "CUSTOM" ? "PREVIOUS_PERIOD" : query.comparison, grouping, ...flags,
      allowPeriodChange: flags.allowPeriodChange || mode === "EXECUTIVE",
    };
    setBusy(true);
    try {
      const res = await fetch("/api/shared-reports", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, mode, settings, ...(expiry === "none" ? { expiresAt: "NONE" } : {}) }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not create the link.");
      setUrl(body.url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create the link.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild><Button size="sm" variant="outline"><Share2 className="mr-1 size-3.5" />Share</Button></DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto text-[11px]">
        <DialogHeader>
          <DialogTitle>Share report</DialogTitle>
          <DialogDescription className="text-[11px]">
            Anyone with the link can view the permitted report. No login, PIN or OTP is required. Downloaded files cannot be recalled.
          </DialogDescription>
        </DialogHeader>
        {url ? (
          <div className="space-y-2">
            <p>Copy the link now. It is shown only once; regenerate it later if you lose it.</p>
            <div className="flex gap-2">
              <Input readOnly value={url} className="h-8 text-[11px]" onFocus={(e) => e.currentTarget.select()} />
              <Button size="sm" onClick={() => { void navigator.clipboard.writeText(url); toast.success("Link copied."); }}><Copy className="mr-1 size-3.5" />Copy</Button>
            </div>
            <Button size="sm" variant="outline" asChild><a href={url} target="_blank" rel="noreferrer noopener">Preview</a></Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1"><Label>Name</Label><Input className="h-8 text-[11px]" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. December After Sales" /></div>
            <div className="space-y-1">
              <Label>Type</Label>
              <Select value={mode} onValueChange={(v) => setMode(v as ShareMode)}>
                <SelectTrigger className="h-8 text-[11px]"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="SNAPSHOT">Snapshot</SelectItem><SelectItem value="LIVE">Live report</SelectItem><SelectItem value="EXECUTIVE">Executive dashboard</SelectItem></SelectContent>
              </Select>
              <p className="text-muted-foreground">{MODE_HELP[mode]}</p>
            </div>
            {departments.length > 1 && (
              <div className="space-y-1"><Label>Departments (fixed at creation)</Label>
                <FilterMultiSelect label="Department" emptyLabel="All departments in my scope" className="h-8 text-[11px]" values={depts}
                  options={departments.map((d) => ({ value: String(d.departmentId), label: d.departmentName }))} onChange={setDepts} />
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label>Permitted from</Label><Input type="date" className="h-8 text-[11px]" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} /></div>
              <div className="space-y-1"><Label>Permitted to</Label><Input type="date" className="h-8 text-[11px]" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} /></div>
            </div>
            <p className="text-muted-foreground">Opens on {query.from} to {query.to} ({query.basis.toLowerCase()} date, {query.source === "ALL" ? "all sources" : query.source}).</p>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label>Expiry</Label>
                <Select value={expiry} onValueChange={(v) => setExpiry(v as "default" | "none")}>
                  <SelectTrigger className="h-8 text-[11px]"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="default">{mode === "EXECUTIVE" ? "30 days (renewable)" : "7 days"}</SelectItem><SelectItem value="none">No expiry</SelectItem></SelectContent>
                </Select>
              </div>
              <div className="space-y-1"><Label>Default grouping</Label>
                <Select value={grouping} onValueChange={(v) => setGrouping(v as GroupBy)}>
                  <SelectTrigger className="h-8 text-[11px]"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="EMPLOYEE">Employee</SelectItem><SelectItem value="CATEGORY">Category</SelectItem><SelectItem value="MONTH">Month</SelectItem><SelectItem value="FTI">FTI</SelectItem></SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {([["allowPeriodChange", "Viewers can change the period"], ["employeeDetail", "Show employee names"], ["descriptions", "Show transaction descriptions"], ["receipts", "Allow receipt images"], ["receiptLinks", "Show receipt links in Excel"], ["excel", "Allow Excel"], ["pdf", "Allow PDF"], ["print", "Allow printing"]] as const).map(([k, label]) => (
                <label key={k} className="flex items-center gap-2"><Checkbox checked={flags[k] || (k === "allowPeriodChange" && mode === "EXECUTIVE")} disabled={k === "allowPeriodChange" && mode === "EXECUTIVE"} onCheckedChange={flag(k)} />{label}</label>
              ))}
            </div>
            <p className="text-muted-foreground">Printing controls the app action only. Receipt images and links are off unless you turn them on.</p>
            <Button size="sm" className="w-full" disabled={busy || !name.trim()} onClick={create}>{busy ? "Creating…" : "Create link"}</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
