"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ReportModel } from "@/lib/expenseAnalytics/report";
import { changeText, peso, type Measure } from "./query";

const INK = "var(--color-primary, #2563eb)"; // one hue: magnitude only

function Stat({ title, centavos, change, sub, onClick }: { title: string; centavos: string; change?: string; sub?: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={!onClick} className="text-left focus-visible:outline-2 focus-visible:outline-ring rounded-lg disabled:cursor-default">
      <Card className={`h-full transition-colors ${onClick ? "hover:bg-muted/40" : ""}`}>
        <CardHeader className="pb-1"><CardTitle className="text-[11px] font-medium text-muted-foreground">{title}</CardTitle></CardHeader>
        <CardContent>
          <div className="text-xl font-semibold tabular-nums">{centavos}</div>
          {change && <div className="text-[11px] text-muted-foreground tabular-nums">{change}</div>}
          {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
        </CardContent>
      </Card>
    </button>
  );
}

function ShareList({ title, nodes, total }: { title: string; nodes: { key: string; label: string; centavos: number }[]; total: number }) {
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-[12px]">{title}</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        {nodes.length === 0 && <p className="text-[11px] text-muted-foreground">No spend in this selection.</p>}
        {nodes.slice(0, 6).map((n) => (
          <div key={n.key}>
            <div className="flex justify-between text-[11px]"><span className="truncate pr-2">{n.label}</span><span className="tabular-nums">{peso(n.centavos)} · {total ? Math.round((n.centavos / total) * 100) : 0}%</span></div>
            <div className="mt-1 h-1.5 rounded-full bg-muted"><div className="h-1.5 rounded-full" style={{ width: `${total ? (n.centavos / total) * 100 : 0}%`, background: INK }} /></div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function ExpenseSummary({ model, onSelectMeasure, onOpenDetail }: {
  model: ReportModel;
  /** Omitted in shared views, which have no internal navigation. */
  onSelectMeasure?: (m: Measure) => void;
  onOpenDetail?: () => void;
}) {
  const pick = (m: Measure) => (onSelectMeasure ? () => onSelectMeasure(m) : undefined);
  const s = model.summary;
  const trend = model.groups.MONTH.map((n) => ({ month: n.label, amount: n.centavos / 100 }));
  const util = model.budget.utilizationPct;
  const total = s.totalCentavos;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat title="Total spend (approved)" centavos={peso(total)} change={changeText(model.compare.totalCentavos)} sub={`${s.receiptCount} receipts`} onClick={pick("TOTAL")} />
        <Stat title="Gas" centavos={peso(s.gasCentavos)} change={changeText(model.compare.gasCentavos)} onClick={pick("GAS")} />
        <Stat title="Toll" centavos={peso(s.tollCentavos)} change={changeText(model.compare.tollCentavos)} onClick={pick("TOLL")} />
        <Stat title="Miscellaneous" centavos={peso(s.miscCentavos)} change={changeText(model.compare.miscCentavos)} onClick={pick("MISC")} />
        <Stat title="Budget utilization" centavos={util === null ? "N/A" : `${util}%`} sub={`Whole liquidations by approval date · ${model.budget.lines.length} compared`} onClick={pick("BUDGET")} />
      </div>
      <p className="text-[11px] text-muted-foreground">
        Pending {peso(model.pending.totalCentavos)} · Rejected {peso(model.rejected.totalCentavos)} (not in approved totals)
        {model.excludedMissingDate > 0 && ` · ${model.excludedMissingDate} receipt(s) excluded, no date for this basis`}
        {model.comparison.range && ` · Compared with ${model.comparison.range.from} to ${model.comparison.range.to}`}
      </p>
      <div className="grid gap-3 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2"><CardTitle className="text-[12px]">Spend by month</CardTitle></CardHeader>
          <CardContent className="h-56">
            {trend.length === 0 ? <p className="text-[11px] text-muted-foreground">No spend in this selection.</p> : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trend} margin={{ left: 0, right: 8, top: 4 }}>
                  <CartesianGrid vertical={false} strokeOpacity={0.15} />
                  <XAxis dataKey="month" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} />
                  <YAxis tick={{ fontSize: 10 }} tickLine={false} axisLine={false} width={56} tickFormatter={(v) => Number(v).toLocaleString("en-PH")} />
                  <Tooltip formatter={(v) => peso(Math.round(Number(v) * 100))} contentStyle={{ fontSize: 11 }} />
                  <Bar dataKey="amount" fill={INK} radius={[4, 4, 0, 0]} maxBarSize={36} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
        <ShareList title="Category shares" nodes={model.groups.CATEGORY} total={total} />
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <ShareList title="Top employees" nodes={model.groups.EMPLOYEE} total={total} />
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-[12px]">Items for review</CardTitle></CardHeader>
          <CardContent className="space-y-1.5 text-[11px]">
            {model.insights.map((i) => <p key={i.id}>{i.text}</p>)}
            {model.audit.length > 0 && <p>{model.audit.filter((a) => a.kind === "MISSING_IMAGE").length} receipt(s) without images · {model.audit.filter((a) => a.kind === "DUPLICATE_REFERENCE").length} possible duplicate reference(s). Flags prompt review only.</p>}
            {model.insights.length === 0 && model.audit.length === 0 && <p className="text-muted-foreground">Nothing to review for this selection.</p>}
            {onOpenDetail && <button type="button" className="text-primary underline" onClick={onOpenDetail}>Open detailed analytics</button>}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
