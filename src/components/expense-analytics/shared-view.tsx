"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { DatePickerInput } from "@/components/ui/date-picker";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { groupRows } from "@/lib/expenseAnalytics/model";
import type { ReportModel } from "@/lib/expenseAnalytics/report";
import type { GroupBy } from "@/lib/expenseAnalytics/types";
import { collectKeys, Tree } from "./detail";
import { DATE_DISPLAY_FORMAT, displayDate, displayTimestamp, peso } from "./query";
import { ExpenseSummary } from "./summary";

interface Payload {
  name: string;
  mode: "SNAPSHOT" | "LIVE" | "EXECUTIVE";
  model: ReportModel;
  settings: { grouping: GroupBy; excel: boolean; pdf: boolean; print: boolean; receipts: boolean; allowPeriodChange: boolean; range: { from: string; to: string }; defaultRange: { from: string; to: string } };
}

/** The public, read-only report. No sidebar, no internal navigation. */
export function SharedView({ token }: { token: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [group, setGroup] = useState<GroupBy | null>(null);
  const [periodError, setPeriodError] = useState(false);
  const base = `/api/shared-reports/${encodeURIComponent(token)}`;

  const load = useCallback(async (range?: { from: string; to: string }) => {
    const qs = range ? `?from=${range.from}&to=${range.to}` : "";
    const res = await fetch(`${base}/report${qs}`, { cache: "no-store", referrerPolicy: "no-referrer" });
    if (!res.ok) {
      // A failed period change keeps the report that is already on screen; only a failed first load means the link is unavailable.
      if (range) setPeriodError(true); else setState("unavailable");
      return;
    }
    setPeriodError(false);
    const body = (await res.json()) as Payload;
    setData(body);
    setFrom(body.model.filters.range.from);
    setTo(body.model.filters.range.to);
    setState("ready");
  }, [base]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const model = data?.model;
  const active = group ?? data?.settings.grouping ?? "EMPLOYEE";
  const nodes = useMemo(() => (model ? groupRows(model.receipts, active, model.filters.basis) : []), [model, active]);

  if (state === "loading") return <div className="p-8 text-center text-[11px] text-muted-foreground">Loading report…</div>;
  if (state === "unavailable" || !data || !model) return <div className="p-8 text-center text-[11px] text-muted-foreground">This link is unavailable.</div>;
  const s = data.settings;

  async function print() {
    const res = await fetch(`${base}/export?format=pdf&selection=complete&inline=1`, { cache: "no-store", referrerPolicy: "no-referrer" });
    if (!res.ok) return;
    const url = URL.createObjectURL(await res.blob());
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
    frame.src = url;
    frame.onload = () => { frame.contentWindow?.print(); setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 60_000); };
    document.body.appendChild(frame);
  }

  return (
    <div className="mx-auto max-w-6xl space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">{data.name}</h1>
          <p className="text-[11px] text-muted-foreground">
            {displayDate(model.filters.range.from)} to {displayDate(model.filters.range.to)} · approved · PHP · {data.mode === "SNAPSHOT" ? "snapshot taken" : "generated"} {displayTimestamp(model.generatedAt)}
          </p>
        </div>
        <div className="flex gap-2">
          {s.excel && <Button size="sm" variant="outline" asChild><a href={`${base}/export?format=xlsx&selection=complete`}>Excel</a></Button>}
          {s.pdf && <Button size="sm" variant="outline" asChild><a href={`${base}/export?format=pdf&selection=complete`}>PDF</a></Button>}
          {s.print && s.pdf && <Button size="sm" variant="outline" onClick={print}>Print</Button>}
        </div>
      </div>
      {s.allowPeriodChange && data.mode !== "SNAPSHOT" && (
        <div className="flex flex-wrap items-end gap-2">
          <DatePickerInput aria-label="Period from" displayFormat={DATE_DISPLAY_FORMAT} className="h-8 w-40 text-[11px]" value={from} min={s.range.from} max={s.range.to} onChange={setFrom} />
          <DatePickerInput aria-label="Period to" displayFormat={DATE_DISPLAY_FORMAT} className="h-8 w-40 text-[11px]" value={to} min={s.range.from} max={s.range.to} onChange={setTo} />
          <Button size="sm" onClick={() => void load({ from, to })}>Apply</Button>
          {periodError && <span role="alert" className="text-[11px] text-destructive">Could not change the period. Showing the previous one.</span>}
        </div>
      )}
      <ExpenseSummary model={model} />
      <div className="flex flex-wrap items-center gap-2">
        {(["EMPLOYEE", "CATEGORY", "MONTH", "FTI"] as GroupBy[]).map((g) => (
          <Button key={g} size="sm" variant={active === g ? "default" : "outline"} aria-pressed={active === g} onClick={() => { setGroup(g); setOpen(new Set()); }}>{g.charAt(0) + g.slice(1).toLowerCase()}</Button>
        ))}
        <Button size="sm" variant="outline" onClick={() => setOpen(new Set(collectKeys(nodes)))}>Expand all</Button>
        <Button size="sm" variant="outline" onClick={() => setOpen(new Set())}>Collapse all</Button>
      </div>
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader><TableRow><TableHead className="text-[10px]">{active.charAt(0) + active.slice(1).toLowerCase()}</TableHead><TableHead className="text-right text-[10px]">Receipts</TableHead><TableHead className="text-right text-[10px]">Amount</TableHead></TableRow></TableHeader>
          <TableBody>
            {nodes.length === 0 && <TableRow><TableCell colSpan={3} className="text-[11px] text-muted-foreground">No receipts in this report.</TableCell></TableRow>}
            <Tree nodes={nodes} open={open} toggle={(k) => setOpen((cur) => { const n = new Set(cur); if (n.has(k)) n.delete(k); else n.add(k); return n; })}
              receiptHref={(r) => (s.receipts && r.imageUrl ? `${base}/receipt/${encodeURIComponent(r.receiptItemId)}` : null)} />
            {nodes.length > 0 && <TableRow className="font-medium"><TableCell className="text-[11px]">Total</TableCell><TableCell className="text-right text-[11px]">{model.receipts.length}</TableCell><TableCell className="text-right text-[11px] tabular-nums">{peso(model.summary.totalCentavos)}</TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
