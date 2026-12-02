"use client";

import { useMemo, useRef, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DatePickerInput } from "@/components/ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Textarea } from "@/components/ui/textarea";
import { SkippedStockNotice, StockLineHint, WarehouseSelect, useStockCheck } from "@/components/inventory/dr-stock";
import { RELEASE_PURPOSES, manilaToday, type ReleaseDr, type StockCheck } from "@/lib/inventory/domain";
import type { ReleaseView } from "@/lib/inventory/releaseReport";
import type { Warehouse } from "@/types/warehouse";

export interface ReleaseOptions {
  products: { productId: string; productCode: string; productName: string; unit: string }[];
  trackedProductIds: string[];
  technicians: { userId: string; fullName: string }[];
  companies: { companyId: string; companyName: string; customer: boolean }[];
  drs: ReleaseDr[];
}

const NONE = "none";

/** New stock release. Mounted only while open, so it always starts blank. */
export function ReleaseForm({ options, warehouses, onClose, onSaved }: {
  options: ReleaseOptions;
  warehouses: Warehouse[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const nextKey = useRef(1);
  const [warehouseId, setWarehouseId] = useState("");
  const [date, setDate] = useState(manilaToday());
  const [technicianUserId, setTechnicianUserId] = useState("");
  const [purpose, setPurpose] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [drNumber, setDrNumber] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState([{ key: 0, productId: "", qty: "1" }]);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const productById = useMemo(() => new Map(options.products.map((p) => [p.productId, p])), [options.products]);
  const productName = (id: string) => productById.get(id)?.productName || id;
  const warehouseName = (id: string) => warehouses.find((w) => w.warehouseId === id)?.name || id;

  const productOptions = useMemo(() => {
    const tracked = new Set(options.trackedProductIds);
    return options.products
      .filter((p) => tracked.has(p.productId))
      .sort((a, b) => a.productName.localeCompare(b.productName))
      .map((p) => ({ value: p.productId, label: `${p.productName} — ${p.productCode}` }));
  }, [options]);
  const technicianOptions = useMemo(
    () => [...options.technicians].sort((a, b) => a.fullName.localeCompare(b.fullName)).map((t) => ({ value: t.userId, label: t.fullName })),
    [options.technicians],
  );
  const companyOptions = useMemo(
    () => [{ value: NONE, label: "No customer" }, ...options.companies.filter((c) => c.customer).sort((a, b) => a.companyName.localeCompare(b.companyName)).map((c) => ({ value: c.companyId, label: c.companyName }))],
    [options.companies],
  );
  const matchesCustomer = (dr: ReleaseDr, id: string) => !id || dr.companyId === id || dr.forCompanyId === id;
  const drOptions = [
    { value: NONE, label: "No DR" },
    ...options.drs
      .filter((dr) => matchesCustomer(dr, companyId))
      .sort((a, b) => b.drNumber - a.drNumber)
      .map((dr) => ({ value: String(dr.drNumber), label: `DR #${dr.drNumber} · ${dr.date}` })),
  ];

  const chooseCompany = (value: string) => {
    const id = value === NONE ? "" : value;
    setCompanyId(id);
    const dr = options.drs.find((d) => String(d.drNumber) === drNumber);
    if (dr && !matchesCustomer(dr, id)) setDrNumber("");
  };
  const chooseDr = (value: string) => {
    const next = value === NONE ? "" : value;
    setDrNumber(next);
    const dr = options.drs.find((d) => String(d.drNumber) === next);
    if (dr && !companyId) setCompanyId(dr.forCompanyId || dr.companyId);
  };

  const checkInput = lines.map((l) => ({ productId: l.productId, quantity: Number(l.qty) || 0 }));
  const { check } = useStockCheck({ warehouseId, lines: checkInput, date });

  const setLine = (key: number, patch: { productId?: string; qty?: string }) =>
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const save = async () => {
    const items = lines.filter((l) => l.productId).map((l) => ({ productId: l.productId, qty: Number(l.qty) }));
    if (!warehouseId) { toast.error("Choose a warehouse."); return; }
    if (!technicianUserId) { toast.error("Choose a technician."); return; }
    if (!purpose) { toast.error("Choose a purpose."); return; }
    if (!items.length) { toast.error("Add at least one product."); return; }
    // The ref also stops a second click that lands before the button re-renders as disabled.
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const res = await fetch("/api/inventory/releases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, warehouseId, technicianUserId, purpose, companyId, drNumber: drNumber ? Number(drNumber) : null, note, items }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; check?: StockCheck; release?: ReleaseView };
      if (!res.ok || !body.release) {
        const hint = res.status === 409 && body.check ? " Enter or correct the count in Stock on Hand." : "";
        toast.error(`${body.error || "Failed to save the release."}${hint}`);
        return;
      }
      toast.success(`${body.release.releaseNo} saved. Stock deducted.`);
      if (body.check?.result === "needs_approval") {
        const used = body.check.lines.filter((l) => l.result === "needs_approval").map((l) => `${productName(l.productId)}: uses ${l.safetyUsed} of ${l.safetyStock}`);
        toast.warning(`Safety stock used. ${used.join("; ")}`);
      }
      onSaved();
    } catch {
      toast.error("Could not confirm the save. Check the release list before trying again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>New stock release</DialogTitle>
          <DialogDescription>Parts handed to a technician. Saving deducts them from stock. No prices, and nothing appears on a client document.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <WarehouseSelect label="From warehouse" value={warehouseId} onChange={setWarehouseId} warehouses={warehouses} />
            <div className="space-y-2">
              <Label>Date handed over</Label>
              <DatePickerInput value={date} onChange={setDate} max={manilaToday()} />
            </div>
            <div className="space-y-2">
              <Label>Technician <span className="text-destructive">*</span></Label>
              <SearchableSelect value={technicianUserId} onValueChange={setTechnicianUserId} options={technicianOptions} placeholder="Select technician" />
            </div>
            <div className="space-y-2">
              <Label>Purpose <span className="text-destructive">*</span></Label>
              <SearchableSelect value={purpose} onValueChange={setPurpose} options={RELEASE_PURPOSES.map((p) => ({ value: p, label: p }))} placeholder="Select purpose" />
            </div>
            <div className="space-y-2">
              <Label>Customer</Label>
              <SearchableSelect value={companyId || NONE} onValueChange={chooseCompany} options={companyOptions} placeholder="No customer" />
            </div>
            <div className="space-y-2">
              <Label>Delivery receipt</Label>
              <SearchableSelect value={drNumber || NONE} onValueChange={chooseDr} options={drOptions} placeholder="No DR" />
            </div>
          </div>
          <div className="space-y-2">
            <Label>Note {purpose === "Other" && <span className="text-destructive">*</span>}</Label>
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="space-y-3">
            <Label>Items</Label>
            {lines.map((line, idx) => (
              <div key={line.key} className="space-y-1">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <SearchableSelect
                      value={line.productId}
                      onValueChange={(v) => setLine(line.key, { productId: v })}
                      options={productOptions}
                      placeholder="Select product"
                      emptyText="No matching tracked product."
                      triggerProps={{ autoFocus: idx > 0 }}
                    />
                  </div>
                  <Input aria-label={`Quantity for item ${idx + 1}`} className="w-20 shrink-0" type="number" inputMode="decimal" min={0} step="any" value={line.qty} onChange={(e) => setLine(line.key, { qty: e.target.value })} />
                  <span className="w-10 shrink-0 pt-2 text-xs text-muted-foreground">{productById.get(line.productId)?.unit ?? ""}</span>
                  <Button variant="ghost" size="icon" className="shrink-0 text-destructive" aria-label={`Remove item ${idx + 1}`} disabled={lines.length === 1} onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <StockLineHint check={check} productId={line.productId} warehouseName={warehouseName(warehouseId)} productName={productName(line.productId)} safetyMode="warn" />
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setLines((prev) => [...prev, { key: nextKey.current++, productId: "", qty: "1" }])}>
              <Plus className="mr-2 h-4 w-4" />Add item
            </Button>
            <SkippedStockNotice check={check} warehouseName={warehouseName} productName={productName} documentLabel="Release" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Close</Button>
          <Button onClick={() => void save()} disabled={saving}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save release</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
