"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Ban, Download, Plus, Printer } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DatePickerInput } from "@/components/ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EntityTable } from "@/components/ui/entity-table";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useActiveWarehouses } from "@/components/inventory/dr-stock";
import { ReleaseForm, type ReleaseOptions } from "@/components/inventory/release-form";
import { RELEASE_PURPOSES, canPerform, type AccessLevel } from "@/lib/inventory/domain";
import { exportStockReleases } from "@/lib/inventory/releaseExport";
import { filterReleases, releaseStatusLabel, releaseTotals, type FilteredRelease, type ReleaseFilters, type ReleaseNames, type ReleaseView } from "@/lib/inventory/releaseReport";
import { releaseSlipHtml } from "@/lib/inventory/releaseSlip";

type Data = ReleaseOptions & { level: AccessLevel; releases: ReleaseView[] };

const NO_FILTERS: ReleaseFilters = { from: "", to: "", technicianUserId: "", purpose: "", companyId: "", warehouseId: "", productQuery: "", showCancelled: false };
const ALL = "all";

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || "Request failed.");
  return body as T;
}

const sum = (items: { qty: number }[]) => Math.round(items.reduce((n, i) => n + i.qty, 0) * 10000) / 10000;

function StatusBadge({ release }: { release: ReleaseView }) {
  const variant = release.status === "cancelled" || release.incomplete ? "destructive" : "secondary";
  return <Badge variant={variant}>{releaseStatusLabel(release)}</Badge>;
}

export default function StockReleasesPage() {
  const warehouses = useActiveWarehouses();
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState<ReleaseFilters>(NO_FILTERS);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState("");
  const [cancelling, setCancelling] = useState(false);

  const load = useCallback(
    () => api<Data>("/api/inventory/releases")
      .then(setData)
      .catch((error) => toast.error(error instanceof Error ? error.message : "Failed to load releases."))
      .finally(() => setLoading(false)),
    [],
  );
  useEffect(() => { void load(); }, [load]);

  const names = useMemo(() => {
    const products = new Map((data?.products ?? []).map((p) => [p.productId, { code: p.productCode, name: p.productName, unit: p.unit }]));
    const companies = new Map((data?.companies ?? []).map((c) => [c.companyId, c.companyName]));
    const users = new Map((data?.technicians ?? []).map((t) => [t.userId, t.fullName]));
    const byWarehouse = new Map(warehouses.map((w) => [w.warehouseId, w]));
    return {
      product: (id: string) => products.get(id) ?? { code: "", name: id, unit: "" },
      company: (id: string) => (id ? companies.get(id) ?? id : ""),
      user: (id: string) => users.get(id) ?? "",
      warehouse: (id: string) => byWarehouse.get(id)?.name ?? id,
      warehouseAddress: (id: string) => [byWarehouse.get(id)?.addressLines ?? "", byWarehouse.get(id)?.cityProvincePostal ?? ""],
    } satisfies ReleaseNames & { user(id: string): string; warehouseAddress(id: string): string[] };
  }, [data, warehouses]);

  const level = data?.level ?? "view";
  const rows = useMemo(() => filterReleases(data?.releases ?? [], filters, names.product), [data, filters, names]);
  const totals = useMemo(
    () => releaseTotals(rows).sort((a, b) => names.product(a.productId).name.localeCompare(names.product(b.productId).name)),
    [rows, names],
  );
  const selected = data?.releases.find((r) => r.releaseId === openId);

  const set = (patch: Partial<ReleaseFilters>) => setFilters((prev) => ({ ...prev, ...patch }));
  /** Filter choices come from the releases themselves, so every option matches something. */
  const choices = (all: string, pick: (r: ReleaseView) => [string, string]) => {
    const seen = new Map((data?.releases ?? []).map(pick).filter(([value]) => value));
    return [{ value: ALL, label: all }, ...[...seen].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label }))];
  };
  const select = (label: string, key: "technicianUserId" | "purpose" | "companyId" | "warehouseId", options: { value: string; label: string }[]) => (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <SearchableSelect value={filters[key] || ALL} onValueChange={(v) => set({ [key]: v === ALL ? "" : v })} options={options} placeholder={label} />
    </div>
  );

  const print = (release: ReleaseView) => {
    const win = window.open("", "_blank");
    if (!win) { toast.error("Allow pop-ups to print the release slip."); return; }
    win.document.write(releaseSlipHtml(release, names));
    win.document.close();
  };

  const cancel = async (release: ReleaseView) => {
    if (!window.confirm(`Cancel ${release.releaseNo}? The stock goes back to ${names.warehouse(release.warehouseId)}.`)) return;
    setCancelling(true);
    try {
      await api(`/api/inventory/releases/${encodeURIComponent(release.releaseId)}/cancel`, { method: "POST" });
      toast.success(`${release.releaseNo} cancelled.`);
      setOpenId("");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to cancel the release.");
    } finally {
      setCancelling(false);
    }
  };

  const columns: ColumnDef<FilteredRelease>[] = [
    { id: "date", header: "Date", accessorFn: (r) => r.release.date },
    { id: "releaseNo", header: "Release no.", accessorFn: (r) => r.release.releaseNo },
    { id: "technician", header: "Technician", accessorFn: (r) => r.release.technicianName },
    { id: "purpose", header: "Purpose", accessorFn: (r) => r.release.purpose },
    { id: "customer", header: "Customer", accessorFn: (r) => names.company(r.release.companyId) },
    { id: "dr", header: "DR", accessorFn: (r) => (r.release.drNumber === null ? "" : `#${r.release.drNumber}`) },
    { id: "warehouse", header: "Warehouse", accessorFn: (r) => names.warehouse(r.release.warehouseId) },
    { id: "items", header: "Items", accessorFn: (r) => `${r.matchedItems.length} lines · ${sum(r.matchedItems)} pcs` },
    { id: "status", header: "Status", accessorFn: (r) => releaseStatusLabel(r.release), cell: ({ row }) => <StatusBadge release={row.original.release} /> },
  ];

  return (
    <>
      <div className="min-w-0 space-y-4 p-3 sm:p-6">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1">
            <Label className="text-xs">From date</Label>
            <DatePickerInput value={filters.from} onChange={(v) => set({ from: v })} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">To date</Label>
            <DatePickerInput value={filters.to} onChange={(v) => set({ to: v })} />
          </div>
          {select("Technician", "technicianUserId", choices("All technicians", (r) => [r.technicianUserId, r.technicianName]))}
          {select("Purpose", "purpose", [{ value: ALL, label: "All purposes" }, ...RELEASE_PURPOSES.map((p) => ({ value: p, label: p }))])}
          {select("Customer", "companyId", choices("All customers", (r) => [r.companyId, names.company(r.companyId)]))}
          {select("Warehouse", "warehouseId", choices("All warehouses", (r) => [r.warehouseId, names.warehouse(r.warehouseId)]))}
          <div className="space-y-1">
            <Label className="text-xs" htmlFor="release-item-search">Item</Label>
            <Input id="release-item-search" value={filters.productQuery} onChange={(e) => set({ productQuery: e.target.value })} placeholder="Product name or code" />
          </div>
          <div className="flex items-end justify-between gap-2">
            <label className="flex items-center gap-2 pb-2 text-sm">
              <input type="checkbox" checked={filters.showCancelled} onChange={(e) => set({ showCancelled: e.target.checked })} />
              Show cancelled
            </label>
            <Button variant="ghost" size="sm" onClick={() => setFilters(NO_FILTERS)}>Clear filters</Button>
          </div>
        </div>

        <EntityTable
          title="Stock Releases"
          columns={columns}
          data={rows}
          loading={loading}
          hideTransferButtons
          onRowClick={(r) => setOpenId(r.release.releaseId)}
          headerActions={
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={!rows.length} onClick={() => void exportStockReleases(rows, names).catch(() => toast.error("Export failed."))}>
                <Download className="mr-2 h-4 w-4" />Export Excel
              </Button>
              {canPerform(level, "release:create") && <Button onClick={() => setCreating(true)}><Plus className="mr-2 h-4 w-4" />New release</Button>}
            </div>
          }
          getRowId={(r) => r.release.releaseId}
          mobileLayout={{
            primary: ["releaseNo", "technician", "status", "date"],
            labels: { date: "Date", releaseNo: "Release no.", technician: "Technician", purpose: "Purpose", customer: "Customer", dr: "DR", warehouse: "Warehouse", items: "Items", status: "Status" },
          }}
        />

        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Item totals for the releases listed</h2>
          {totals.length === 0 ? (
            <p className="text-sm text-muted-foreground">No released items match.</p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground"><th className="p-2 font-medium">Product</th><th className="p-2 text-right font-medium">Qty</th><th className="p-2 font-medium">Unit</th></tr></thead>
                <tbody>
                  {totals.map((t) => (
                    <tr key={t.productId} className="border-b last:border-0">
                      <td className="p-2 break-words">{names.product(t.productId).name}</td>
                      <td className="p-2 text-right tabular-nums">{t.qty}</td>
                      <td className="p-2">{names.product(t.productId).unit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {creating && data && (
        <ReleaseForm options={data} warehouses={warehouses} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); void load(); }} />
      )}

      <Dialog open={!!selected} onOpenChange={(open) => { if (!open && !cancelling) setOpenId(""); }}>
        {selected && (
          <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">{selected.releaseNo}<StatusBadge release={selected} /></DialogTitle>
              <DialogDescription>
                {[selected.date, selected.technicianName, selected.purpose, names.company(selected.companyId), selected.drNumber === null ? "" : `DR #${selected.drNumber}`, `from ${names.warehouse(selected.warehouseId)}`].filter(Boolean).join(" · ")}
              </DialogDescription>
            </DialogHeader>
            {selected.note && <p className="text-sm">{selected.note}</p>}
            <ul className="divide-y rounded-md border text-sm">
              {selected.items.map((item) => (
                <li key={item.productId} className="flex items-start justify-between gap-3 p-2">
                  <span className="min-w-0 break-words">{names.product(item.productId).name}</span>
                  <span className="shrink-0 tabular-nums">{item.qty} {names.product(item.productId).unit}</span>
                </li>
              ))}
              {selected.items.length === 0 && <li className="p-2 text-muted-foreground">No stock lines were saved. Cancel this release and enter it again.</li>}
            </ul>
            <DialogFooter>
              {selected.status === "released" && canPerform(level, "release:cancel") && (
                <Button variant="outline" className="text-destructive" disabled={cancelling} onClick={() => void cancel(selected)}><Ban className="mr-2 h-4 w-4" />Cancel release</Button>
              )}
              {selected.status === "released" && !selected.incomplete && (
                <Button onClick={() => print(selected)}><Printer className="mr-2 h-4 w-4" />Print slip</Button>
              )}
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
