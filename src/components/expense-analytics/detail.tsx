"use client";

import { Fragment, useMemo, useState } from "react";
import { ChevronRight, ChevronDown, ArrowLeft, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FilterMultiSelect } from "@/components/ui/filter-multi-select";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { groupRows } from "@/lib/expenseAnalytics/model";
import type { ReportModel } from "@/lib/expenseAnalytics/report";
import type { GroupBy, GroupNode, ReceiptRow } from "@/lib/expenseAnalytics/types";
import { displayDate, peso, type ExpenseQuery, type Measure } from "./query";

const TAB_FOR: Record<Measure, string> = { TOTAL: "employee", GAS: "fuel", TOLL: "employee", MISC: "misc", BUDGET: "budget" };
const BUCKET_FOR: Partial<Record<Measure, ReceiptRow["bucket"]>> = { GAS: "GAS", TOLL: "TOLL", MISC: "MISC" };
const GROUPS: [GroupBy, string][] = [["EMPLOYEE", "Employee"], ["CATEGORY", "Category"], ["MONTH", "Month"], ["FTI", "FTI"]];
const STATE_LABEL = { UNRECORDED: "Not recorded", RETURNED: "Returned", UNAVAILABLE: "Unavailable", NOT_APPLICABLE: "Not applicable" } as const;

export function collectKeys(nodes: GroupNode[], prefix = ""): string[] {
  return nodes.flatMap((n) => {
    const k = `${prefix}/${n.key}`;
    return n.children.length || n.receipts?.length ? [k, ...collectKeys(n.children, k)] : [];
  });
}

export function Tree({ nodes, open, toggle, prefix = "", depth = 0, receiptHref }: {
  nodes: GroupNode[]; open: Set<string>; toggle: (k: string) => void; prefix?: string; depth?: number;
  /** Where a receipt's image link points; null hides it. */
  receiptHref: (r: ReceiptRow) => string | null;
}) {
  return <>{nodes.map((n) => {
    const key = `${prefix}/${n.key}`;
    const expandable = n.children.length > 0 || (n.receipts?.length ?? 0) > 0;
    const isOpen = open.has(key);
    return (
      <Fragment key={key}>
        <TableRow className={expandable ? "cursor-pointer" : ""} onClick={() => expandable && toggle(key)}>
          <TableCell style={{ paddingLeft: 8 + depth * 16 }} className="text-[11px]">
            {expandable ? (
              // The row click is a mouse convenience; this button is the keyboard and screen-reader path (its click bubbles to the row).
              <button type="button" aria-expanded={isOpen} className="inline-flex items-center gap-1 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ring">
                {isOpen ? <ChevronDown className="size-3" aria-hidden /> : <ChevronRight className="size-3" aria-hidden />}
                {n.label}
              </button>
            ) : (
              <span className="inline-flex items-center gap-1"><span className="inline-block size-3" />{n.label}</span>
            )}
          </TableCell>
          <TableCell className="text-right text-[11px] tabular-nums">{n.receiptCount}</TableCell>
          <TableCell className="text-right text-[11px] tabular-nums">{peso(n.centavos)}</TableCell>
        </TableRow>
        {isOpen && n.children.length > 0 && <Tree key={`${key}/c`} nodes={n.children} open={open} toggle={toggle} prefix={key} depth={depth + 1} receiptHref={receiptHref} />}
        {isOpen && n.receipts?.map((r) => (
          <TableRow key={`${key}/${r.receiptItemId}`} className="bg-muted/30">
            <TableCell style={{ paddingLeft: 8 + (depth + 1) * 16 }} className="text-[11px]">
              {displayDate(r.date)} · {r.description || "—"} · {r.categoryLabel}
              {r.references.length > 0 && <span className="text-muted-foreground"> · {r.references.join(", ")}</span>}
              {receiptHref(r) && <> · <a className="text-primary underline" href={receiptHref(r)!} target="_blank" rel="noreferrer">Receipt</a></>}
            </TableCell>
            <TableCell className="text-right text-[11px]">1</TableCell>
            <TableCell className="text-right text-[11px] tabular-nums">{peso(r.centavos)}</TableCell>
          </TableRow>
        ))}
      </Fragment>
    );
  })}</>;
}

function Grid({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader><TableRow>{head.map((h, i) => <TableHead key={h} className={`text-[10px] ${i ? "text-right" : ""}`}>{h}</TableHead>)}</TableRow></TableHeader>
        <TableBody>
          {rows.length === 0 && <TableRow><TableCell colSpan={head.length} className="text-[11px] text-muted-foreground">Nothing to show.</TableCell></TableRow>}
          {rows.map((r, i) => <TableRow key={i}>{r.map((c, j) => <TableCell key={j} className={`text-[11px] ${j ? "text-right tabular-nums" : ""}`}>{c}</TableCell>)}</TableRow>)}
        </TableBody>
      </Table>
    </div>
  );
}

export function ExpenseDetail({ model, measure, query, onQuery, onBack, employeeOptions, categoryOptions, onTabChange, initialTab, onClearMeasure }: {
  model: ReportModel; measure: Measure; query: ExpenseQuery; onQuery: (q: ExpenseQuery) => void; onBack: () => void;
  /** Every option seen so far, so picking one never hides the others. */
  employeeOptions: { value: string; label: string }[]; categoryOptions: { value: string; label: string }[];
  /** Lets the export menu's Current View follow the active tab. */
  onTabChange?: (tab: string) => void;
  /** Tab to open on; defaults to the one that belongs to the measure. */
  initialTab?: string;
  /** Removes the Gas, Toll or Miscellaneous scoping chip. */
  onClearMeasure?: () => void;
}) {
  const [group, setGroup] = useState<GroupBy>("EMPLOYEE");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState(query.search);
  const [tab, setTab] = useState(initialTab ?? TAB_FOR[measure]);
  const bucket = BUCKET_FOR[measure];
  const receipts = useMemo(() => (bucket && tab === "employee" ? model.receipts.filter((r) => r.bucket === bucket) : model.receipts), [model.receipts, bucket, tab]);
  const nodes = useMemo(() => groupRows(receipts, group, model.filters.basis), [receipts, group, model.filters.basis]);
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const employees = employeeOptions;
  const categories = categoryOptions;
  const dirty = query.employees.length || query.categories.length || query.search || query.source !== "ALL";
  const clearFilters = () => { setSearch(""); onQuery({ ...query, employees: [], categories: [], search: "", source: "ALL" }); };
  const measureLabel = measure === "GAS" ? "Gas" : measure === "TOLL" ? "Toll" : measure === "MISC" ? "Miscellaneous" : null;
  const scoped = bucket && tab === "employee" && measureLabel;

  const fuel = receipts.length ? model.receipts.filter((r) => r.bucket === "GAS") : [];
  const fuelByEmployee = groupRows(fuel, "EMPLOYEE");
  const fuelByFti = groupRows(fuel, "FTI");
  const misc = model.receipts.filter((r) => r.bucket === "MISC");
  const catLabel = new Map(misc.map((r) => [r.category, r.categoryLabel]));
  const miscCats = [...catLabel.keys()].sort((a, b) => catLabel.get(a)!.localeCompare(catLabel.get(b)!));
  const matrix = groupRows(misc, "EMPLOYEE").map((e) => {
    const by = new Map<string, number>();
    for (const r of misc.filter((x) => x.ownerId === e.key)) by.set(r.category, (by.get(r.category) ?? 0) + r.centavos);
    return [e.label, ...miscCats.map((c) => (by.get(c) ? peso(by.get(c)!) : "—")), peso(e.centavos)];
  });
  const employeeName = new Map(model.groups.EMPLOYEE.map((n) => [n.key, n.label]));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="mr-1 size-3.5" />Back to summary</Button>
        {scoped && onClearMeasure && (
          <Button size="sm" variant="outline" onClick={onClearMeasure} aria-label={`Showing ${measureLabel} receipts only. Remove this filter.`}>
            {measureLabel} only<X className="ml-1 size-3" aria-hidden />
          </Button>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="w-40"><FilterMultiSelect label="Employee" emptyLabel="All employees" className="h-8 text-[11px]" values={query.employees} options={employees} onChange={(v) => onQuery({ ...query, employees: v })} /></div>
          <div className="w-40"><FilterMultiSelect label="Category" emptyLabel="All categories" className="h-8 text-[11px]" values={query.categories} options={categories} onChange={(v) => onQuery({ ...query, categories: v })} /></div>
          <Select value={query.source} onValueChange={(v) => onQuery({ ...query, source: v as ExpenseQuery["source"] })}>
            <SelectTrigger className="h-8 w-36 text-[11px]"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="ALL">All sources</SelectItem><SelectItem value="FTI">FTI-linked</SelectItem><SelectItem value="OTHER">Other liquidation</SelectItem></SelectContent>
          </Select>
          <Input className="h-8 w-48 text-[11px]" placeholder="Search…" aria-label="Search receipt descriptions" value={search} onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && onQuery({ ...query, search })} onBlur={() => search !== query.search && onQuery({ ...query, search })} />
          {dirty ? <Button size="sm" variant="ghost" onClick={clearFilters}>Clear</Button> : null}
        </div>
      </div>

      <Tabs value={tab} onValueChange={(t) => { setTab(t); onTabChange?.(t); }}>
        <TabsList>
          <TabsTrigger value="employee">Employee</TabsTrigger><TabsTrigger value="fuel">Fuel</TabsTrigger>
          <TabsTrigger value="misc">Miscellaneous</TabsTrigger><TabsTrigger value="budget">Budget</TabsTrigger><TabsTrigger value="audit">Audit</TabsTrigger>
        </TabsList>

        <TabsContent value="employee" className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Select value={group} onValueChange={(v) => { setGroup(v as GroupBy); setOpen(new Set()); }}>
              <SelectTrigger className="h-8 w-48 text-[11px]"><SelectValue /></SelectTrigger>
              <SelectContent>{GROUPS.map(([v, l]) => <SelectItem key={v} value={v}>Group by {l}</SelectItem>)}</SelectContent>
            </Select>
            <Button size="sm" variant="outline" onClick={() => setOpen(new Set(collectKeys(nodes)))}>Expand all</Button>
            <Button size="sm" variant="outline" onClick={() => setOpen(new Set())}>Collapse all</Button>
            {group === "FTI" && <span className="text-[11px] text-muted-foreground">{new Set(receipts.map((r) => r.controlNo).filter(Boolean)).size} distinct FTIs</span>}
          </div>
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader><TableRow><TableHead className="text-[10px]">{GROUPS.find(([v]) => v === group)![1]}</TableHead><TableHead className="text-right text-[10px]">Receipts</TableHead><TableHead className="text-right text-[10px]">Amount</TableHead></TableRow></TableHeader>
              <TableBody>
                {nodes.length === 0 && <TableRow><TableCell colSpan={3} className="text-[11px] text-muted-foreground">
                  {dirty || scoped ? "No receipts match these filters. " : "No receipts in this period. "}
                  {dirty ? <button type="button" className="text-primary underline" onClick={clearFilters}>Clear filters</button> : scoped && onClearMeasure ? <button type="button" className="text-primary underline" onClick={onClearMeasure}>Show all receipts</button> : "Try a wider date range."}
                </TableCell></TableRow>}
                <Tree nodes={nodes} open={open} toggle={toggle} receiptHref={(r) => r.imageUrl || null} />
                {nodes.length > 0 && <TableRow className="font-medium"><TableCell className="text-[11px]">Total</TableCell><TableCell className="text-right text-[11px]">{receipts.length}</TableCell><TableCell className="text-right text-[11px] tabular-nums">{peso(receipts.reduce((a, r) => a + r.centavos, 0))}</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        <TabsContent value="fuel" className="space-y-3">
          <h3 className="text-[11px] font-semibold">Fuel by employee</h3>
          <Grid head={["Employee", "Receipts", "Amount"]} rows={fuelByEmployee.map((n) => [n.label, n.receiptCount, peso(n.centavos)])} />
          <h3 className="text-[11px] font-semibold">Fuel by FTI</h3>
          <Grid head={["FTI / Other", "Receipts", "Amount"]} rows={fuelByFti.map((n) => [n.label, n.receiptCount, peso(n.centavos)])} />
        </TabsContent>

        <TabsContent value="misc" className="space-y-3">
          <h3 className="text-[11px] font-semibold">Miscellaneous by employee and category</h3>
          <Grid head={["Employee", ...miscCats.map((c) => catLabel.get(c)!), "Total"]} rows={matrix} />
        </TabsContent>

        <TabsContent value="budget" className="space-y-3">
          <p className="text-[11px] text-muted-foreground">
            Whole liquidations approved {displayDate(model.filters.range.from)} to {displayDate(model.filters.range.to)}. Department, employee and source filters apply; category and search do not. Requested funds are not proof of cash disbursement.
          </p>
          <Grid head={["Request", "Kind", "Requested", "Actual", "Overrun"]}
            rows={model.budget.lines.map((l) => [l.key, l.kind, l.requestedCentavos === null ? "Unavailable" : peso(l.requestedCentavos), peso(l.actualCentavos), peso(l.overrunCentavos)])} />
          <p className="text-[11px]">
            Utilization {model.budget.utilizationPct === null ? "N/A" : `${model.budget.utilizationPct}%`} · excluded: {model.budget.excluded.missingFti} missing FTI, {model.budget.excluded.zeroRequested} zero requested
            {model.budget.flags.ambiguous.length > 0 && ` · ambiguous: ${model.budget.flags.ambiguous.join(", ")}`}
            {model.budget.flags.incomplete.length > 0 && ` · incomplete: ${model.budget.flags.incomplete.join(", ")}`}
          </p>
          <h3 className="text-[11px] font-semibold">Cash returns · due {peso(model.returns.dueCentavos)}</h3>
          <Grid head={["Liquidation", "Employee", "Due", "State"]} rows={model.returns.lines.map((l) => [l.liquidationId, employeeName.get(l.ownerId) ?? l.ownerId, peso(l.dueCentavos), STATE_LABEL[l.state]])} />
        </TabsContent>

        <TabsContent value="audit" className="space-y-2">
          <p className="text-[11px] text-muted-foreground">Flags prompt review only.</p>
          <Grid head={["Flag", "Detail", "Receipts"]} rows={model.audit.map((a) => [a.kind === "MISSING_IMAGE" ? "Missing image" : "Possible duplicate", a.detail, a.receiptItemIds.join(", ")])} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
