"use client";

import { SlidersHorizontal } from "lucide-react";
import { DatePickerInput } from "@/components/ui/date-picker";
import { Button } from "@/components/ui/button";
import { FilterMultiSelect } from "@/components/ui/filter-multi-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DATE_DISPLAY_FORMAT, defaultQuery, type ExpenseQuery } from "./query";

/** A wrapping label, so the caption names its control for assistive tech and widens the click target. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-[8rem] flex-col gap-1">
      <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function Pick<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return <Select value={value} onValueChange={(v) => onChange(v as T)}>
    <SelectTrigger className="h-8 text-[11px]"><SelectValue /></SelectTrigger>
    <SelectContent>{options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
  </Select>;
}

/** Filters that differ from the defaults; drives the Clear button and the More badge. */
export function activeFilterCount(q: ExpenseQuery): { more: number; any: boolean } {
  const d = defaultQuery();
  const more = (q.basis !== d.basis ? 1 : 0) + (q.source !== d.source ? 1 : 0) + (q.comparison !== d.comparison ? 1 : 0);
  const any = more > 0 || q.departments.length > 0 || q.employees.length > 0 || q.categories.length > 0 || q.search !== "" || q.from !== d.from || q.to !== d.to;
  return { more, any };
}

/** Changes apply as you make them, so Export and Share always match what is on screen. */
export function FilterBar({ value, onChange, departments, loading }: {
  value: ExpenseQuery;
  onChange: (q: ExpenseQuery) => void;
  departments: { departmentId: number; departmentName: string }[];
  loading: boolean;
}) {
  const set = <K extends keyof ExpenseQuery>(k: K, v: ExpenseQuery[K]) => onChange({ ...value, [k]: v });
  const { more, any } = activeFilterCount(value);
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3" aria-busy={loading}>
      {departments.length > 1 && (
        <Field label="Department">
          <FilterMultiSelect label="Department" emptyLabel="All in scope" className="h-8 text-[11px]" values={value.departments}
            options={departments.map((d) => ({ value: String(d.departmentId), label: d.departmentName }))} onChange={(v) => set("departments", v)} />
        </Field>
      )}
      <Field label="From"><DatePickerInput displayFormat={DATE_DISPLAY_FORMAT} className="h-8 text-[11px]" value={value.from} onChange={(v) => set("from", v)} /></Field>
      <Field label="To"><DatePickerInput displayFormat={DATE_DISPLAY_FORMAT} className="h-8 text-[11px]" value={value.to} onChange={(v) => set("to", v)} /></Field>
      <Popover>
        <PopoverTrigger asChild>
          <Button size="sm" variant="outline"><SlidersHorizontal className="mr-1 size-3.5" />More filters{more > 0 ? ` (${more})` : ""}</Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 space-y-3 text-[11px]">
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
            <Field label="Compare from"><DatePickerInput displayFormat={DATE_DISPLAY_FORMAT} className="h-8 text-[11px]" value={value.compareFrom} onChange={(v) => set("compareFrom", v)} /></Field>
            <Field label="Compare to"><DatePickerInput displayFormat={DATE_DISPLAY_FORMAT} className="h-8 text-[11px]" value={value.compareTo} onChange={(v) => set("compareTo", v)} /></Field>
          </>}
        </PopoverContent>
      </Popover>
      {any && <Button size="sm" variant="ghost" onClick={() => onChange(defaultQuery())}>Clear</Button>}
      {loading && <span className="text-[11px] text-muted-foreground" role="status">Updating…</span>}
    </div>
  );
}
