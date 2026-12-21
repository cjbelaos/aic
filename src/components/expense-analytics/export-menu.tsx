"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SECTIONS } from "@/lib/expenseAnalytics/exportTables";
import { toSearchParams, type ExpenseQuery } from "./query";

type Format = "xlsx" | "pdf" | "print";
type Selection = "current" | "complete" | "custom";

export function ExportMenu({ query, view }: { query: ExpenseQuery; view: string }) {
  const [format, setFormat] = useState<Format>("xlsx");
  const [selection, setSelection] = useState<Selection>("current");
  const [sections, setSections] = useState<string[]>([]);
  const [links, setLinks] = useState(false);
  const [busy, setBusy] = useState(false);

  const url = (inline: boolean) => {
    const p = new URLSearchParams(toSearchParams(query));
    p.set("format", format === "xlsx" ? "xlsx" : "pdf");
    p.set("selection", selection);
    p.set("view", view);
    if (selection === "custom") p.set("sections", sections.join(","));
    if (links) p.set("receiptLinks", "1");
    if (inline) p.set("inline", "1");
    return `/api/reports/expense-analytics/export?${p.toString()}`;
  };

  async function run() {
    if (selection === "custom" && sections.length === 0) { toast.error("Pick at least one section."); return; }
    if (format !== "print") {
      const a = document.createElement("a");
      a.href = url(false);
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(url(true));
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Could not prepare the print copy.");
      const blobUrl = URL.createObjectURL(await res.blob());
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
      frame.src = blobUrl;
      frame.onload = () => {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
        setTimeout(() => { frame.remove(); URL.revokeObjectURL(blobUrl); }, 60_000);
      };
      document.body.appendChild(frame);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not prepare the print copy.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Popover>
      <PopoverTrigger asChild><Button size="sm" variant="outline"><Download className="mr-1 size-3.5" />Export</Button></PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3 text-[11px]">
        <div className="space-y-1">
          <Label className="text-[10px] uppercase text-muted-foreground">Format</Label>
          <Select value={format} onValueChange={(v) => setFormat(v as Format)}>
            <SelectTrigger className="h-8 text-[11px]"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="xlsx">Excel</SelectItem><SelectItem value="pdf">PDF</SelectItem><SelectItem value="print">Print</SelectItem></SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-[10px] uppercase text-muted-foreground">What to include</Label>
          <Select value={selection} onValueChange={(v) => setSelection(v as Selection)}>
            <SelectTrigger className="h-8 text-[11px]"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="current">Current view</SelectItem><SelectItem value="complete">Complete report</SelectItem><SelectItem value="custom">Custom selection</SelectItem></SelectContent>
          </Select>
        </div>
        {selection === "custom" && (
          <div className="max-h-40 space-y-1 overflow-y-auto">
            {SECTIONS.map((s) => (
              <label key={s.id} className="flex items-center gap-2">
                <Checkbox checked={sections.includes(s.id)} onCheckedChange={(c) => setSections((cur) => (c ? [...cur, s.id] : cur.filter((x) => x !== s.id)))} />
                {s.sheet}
              </label>
            ))}
          </div>
        )}
        <label className="flex items-center gap-2"><Checkbox checked={links} onCheckedChange={(c) => setLinks(c === true)} />Include receipt links (Excel transactions)</label>
        <p className="text-muted-foreground">Uses the filters currently applied. Downloaded files cannot be recalled.</p>
        <Button size="sm" className="w-full" onClick={run} disabled={busy}>{busy ? "Preparing…" : format === "print" ? "Print" : "Download"}</Button>
      </PopoverContent>
    </Popover>
  );
}
