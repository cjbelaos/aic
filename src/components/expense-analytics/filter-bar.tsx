"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { FilterMultiSelect } from "@/components/ui/filter-multi-select";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { defaultQuery, type ExpenseQuery } from "./query";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex min-w-[8rem] flex-col gap-1"><Label className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</Label>{children}</div>;
}

function Pick<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return <Select value={value} onValueChange={(v) => onChange(v as T)}>
    <SelectTrigger className="h-8 text-[11px]"><SelectValue /></SelectTrigger>
    <SelectContent>{options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
  </Select>;
}

export function FilterBar({ value, onChange, departments, onApply, loading }: {
  value: ExpenseQuery;
  onChange: (q: ExpenseQuery) => void;
  departments: { departmentId: number; departmentName: string }[];
  onApply: () => void;
  loading: boolean;
}) {
  const set = <K extends keyof ExpenseQuery>(k: K, v: ExpenseQuery[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-3">
      {departments.length > 1 && (
        <Field label="Department">
          <FilterMultiSelect label="Department" emptyLabel="All in scope" className="h-8 text-[11px]" values={value.departments}
            options={departments.map((d) => ({ value: String(d.departmentId), label: d.departmentName }))} onChange={(v) => set("departments", v)} />
        </Field>
      )}
      <Field label="From"><Input type="date" className="h-8 text-[11px]" value={value.from} onChange={(e) => set("from", e.target.value)} /></Field>
      <Field label="To"><Input type="date" className="h-8 text-[11px]" value={value.to} onChange={(e) => set("to", e.target.value)} /></Field>
      <Field label="Date basis">
        <Pick value={value.basis} onChange={(v) => set("basis", v)} options={[["RECEIPT", "Receipt date"], ["APPROVAL", "Approval date"], ["CREATION", "Liquidation created"]]} />
      </Field>
      <Field label="Source">
        <Pick value={value.source} onChange={(v) => set("source", v)} options={[["ALL", "All sources"], ["FTI", "FTI-linked"], ["OTHER", "Other liquidation"]]} />
      </Field>
      <Field label="Compare with">
        <Pick value={value.comparison} onChange={(v) => set("comparison", v)} options={[["PREVIOUS_PERIOD", "Previous period"], ["PREVIOUS_YEAR", "Previous year"], ["CUSTOM", "Custom dates"], ["NONE", "None"]]} />
      </Field>
      {value.comparison === "CUSTOM" && <>
        <Field label="Compare from"><Input type="date" className="h-8 text-[11px]" value={value.compareFrom} onChange={(e) => set("compareFrom", e.target.value)} /></Field>
        <Field label="Compare to"><Input type="date" className="h-8 text-[11px]" value={value.compareTo} onChange={(e) => set("compareTo", e.target.value)} /></Field>
      </>}
      <Button size="sm" onClick={onApply} disabled={loading}>{loading ? "Loading…" : "Apply"}</Button>
      <Button size="sm" variant="ghost" onClick={() => onChange(defaultQuery())}>Reset</Button>
    </div>
  );
}
