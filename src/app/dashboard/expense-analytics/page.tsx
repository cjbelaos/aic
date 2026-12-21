"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PageLoader } from "@/components/ui/logo-loader";
import { FilterBar } from "@/components/expense-analytics/filter-bar";
import { ExpenseSummary } from "@/components/expense-analytics/summary";
import { ShareDialog } from "@/components/expense-analytics/share-dialog";
import { ExportMenu } from "@/components/expense-analytics/export-menu";
import { ExpenseDetail } from "@/components/expense-analytics/detail";
import { defaultQuery, toSearchParams, type ExpenseQuery, type Measure } from "@/components/expense-analytics/query";
import type { ReportModel } from "@/lib/expenseAnalytics/report";

type Dept = { departmentId: number; departmentName: string };
const TAB_FOR: Record<Measure, string> = { TOTAL: "employee", GAS: "fuel", TOLL: "employee", MISC: "misc", BUDGET: "budget" };
type Opt = { value: string; label: string };
const merge = (a: Opt[], b: Opt[]) => [...new Map([...a, ...b].map((o) => [o.value, o])).values()].sort((x, y) => x.label.localeCompare(y.label));

export default function Page() {
  const [access, setAccess] = useState<"loading" | "allowed" | "denied">("loading");
  const [query, setQuery] = useState<ExpenseQuery>(() => defaultQuery());
  const [model, setModel] = useState<ReportModel | null>(null);
  const [departments, setDepartments] = useState<Dept[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"summary" | "detail">("summary");
  const [measure, setMeasure] = useState<Measure>("TOTAL");
  const [detailTab, setDetailTab] = useState("employee");
  const [pool, setPool] = useState<{ employees: Opt[]; categories: Opt[] }>({ employees: [], categories: [] });
  const initialised = useRef(false);
  const seq = useRef(0);

  useEffect(() => {
    let mounted = true;
    void fetch("/api/reports/expense-analytics/access")
      .then(async (r) => (r.ok ? ((await r.json()) as { canAccess?: boolean }).canAccess === true : false))
      .catch(() => false)
      .then((ok) => mounted && setAccess(ok ? "allowed" : "denied"));
    return () => { mounted = false; };
  }, []);

  const load = useCallback(async (q: ExpenseQuery) => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/reports/expense-analytics?${toSearchParams(q)}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Failed to load report.");
      if (mine !== seq.current) return; // a newer filter change superseded this response
      const m = body.model as ReportModel;
      setModel(m);
      setDepartments(body.departments);
      setPool((p) => ({
        employees: merge(p.employees, m.groups.EMPLOYEE.map((n) => ({ value: n.key, label: n.label }))),
        categories: merge(p.categories, m.groups.CATEGORY.map((n) => ({ value: n.key, label: n.label }))),
      }));
      // Start with After Sales when it is in scope; otherwise the scope already limits the view.
      if (!initialised.current) {
        initialised.current = true;
        const afterSales = (body.departments as Dept[]).find((d) => d.departmentName.trim().toLowerCase() === "after sales");
        if (afterSales && (body.departments as Dept[]).length > 1 && q.departments.length === 0) {
          const next = { ...q, departments: [String(afterSales.departmentId)] };
          setQuery(next);
        }
      }
    } catch (e) {
      if (mine !== seq.current) return;
      const message = e instanceof Error ? e.message : "Failed to load report.";
      setError(message);
      toast.error(message);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (access !== "allowed") return;
    // Debounced so typing a date or toggling several filters sends one request.
    const timer = window.setTimeout(() => void load(query), 250);
    return () => window.clearTimeout(timer);
  }, [access, query, load]);

  if (access === "loading") return <PageLoader label="Loading expense analytics…" />;
  if (access === "denied") return <div className="py-12 text-center text-muted-foreground">You do not have access to Expense Analytics.</div>;

  const deptNames = query.departments.length
    ? departments.filter((d) => query.departments.includes(String(d.departmentId))).map((d) => d.departmentName).join(", ")
    : departments.length > 1 ? "All departments in scope" : departments[0]?.departmentName ?? "";
  const openDetail = (m: Measure, tab: string) => { setMeasure(m); setDetailTab(tab); setView("detail"); };

  return (
    <div className="space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
        <h1 className="text-lg font-semibold">Expense Analytics</h1>
        {model && (
          <p className="text-[11px] text-muted-foreground">
            {deptNames && `${deptNames} · `}{model.filters.range.from} to {model.filters.range.to} · {model.filters.basis.toLowerCase()} date · {model.filters.source === "ALL" ? "all sources" : model.filters.source} · approved · PHP · generated {new Date(model.generatedAt).toLocaleString("en-PH", { timeZone: "Asia/Manila" })}
          </p>
        )}
        </div>
        <div className="flex gap-2">
          <ShareDialog query={query} departments={departments} />
          <ExportMenu query={query} view={view === "summary" ? "summary" : detailTab} />
        </div>
      </div>
      <FilterBar value={query} onChange={setQuery} departments={departments} loading={loading} />
      {model?.quality && (model.quality.unresolvedOwners > 0 || model.quality.badAmounts > 0) && (
        <p className="text-[11px] text-warning">
          Data quality: {model.quality.unresolvedOwners} liquidation owner(s) unresolved and {model.quality.badAmounts} unreadable amount(s) excluded.{" "}
          <button type="button" className="underline" onClick={() => openDetail("TOTAL", "audit")}>Review in Audit</button>
        </p>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-[11px]">
          <span>{model ? `Could not refresh the report: ${error} The figures below are from the last successful load.` : `Could not load the report: ${error}`}</span>
          <Button size="sm" variant="outline" disabled={loading} onClick={() => void load(query)}>Try again</Button>
        </div>
      )}
      {!model ? (error ? null : <PageLoader label="Loading report…" />) : view === "summary" ? (
        <ExpenseSummary model={model} onSelectMeasure={(m) => openDetail(m, TAB_FOR[m])} onOpenDetail={() => openDetail("TOTAL", "employee")} />
      ) : (
        <ExpenseDetail key={measure} model={model} measure={measure} query={query} onQuery={setQuery} onBack={() => setView("summary")} onTabChange={setDetailTab} initialTab={detailTab} onClearMeasure={() => setMeasure("TOTAL")} employeeOptions={pool.employees} categoryOptions={pool.categories} />
      )}
    </div>
  );
}
