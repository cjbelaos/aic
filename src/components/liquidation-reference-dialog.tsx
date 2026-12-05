"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { liquidationService } from "@/lib/services/liquidation.service";
import type { LiquidationFull, ReceiptItem, ReferenceEdit } from "@/types/liquidation";

const TEXT_INPUTS = [
  ["siNumber", "SI No."], ["bsNumber", "BI No."], ["orNumber", "OR No."], ["drNumber", "DR No."],
  ["crNumber", "CR No."], ["refNo", "Ref No."], ["checkNo", "Check No."], ["cvNo", "CV No."],
  ["tin", "TIN"], ["supplierName", "Supplier Name"], ["address", "Address"],
] as const;

const peso = (value: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(value);
const round2 = (value: number) => Math.round(value * 100) / 100;

function toEdit(item: ReceiptItem): ReferenceEdit {
  return {
    receiptItemId: item.receiptItemId,
    date: item.date,
    ...(Object.fromEntries(TEXT_INPUTS.map(([key]) => [key, item[key] || ""])) as Record<(typeof TEXT_INPUTS)[number][0], string>),
    vatApplied: Number(item.vat) > 0,
  };
}

/** Mirrors the server calculation so the user sees the money effect before saving. */
function previewMoney(item: ReceiptItem, vatApplied: boolean) {
  const ewt = item.ewt || 0;
  const gross = item.grossAmount ?? round2(item.amount + (item.vat || 0) + ewt);
  if (vatApplied === Number(item.vat) > 0) return { gross, vat: item.vat || 0, net: item.amount };
  const vat = vatApplied ? round2((gross / 1.12) * 0.12) : 0;
  return { gross, vat, net: Math.max(0, round2(gross - vat - ewt)) };
}

export function LiquidationReferenceDialog({ liquidation, onClose, onSaved }: {
  liquidation: LiquidationFull;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [edits, setEdits] = useState(() => liquidation.items.map(toEdit));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const changed = edits.filter((edit, i) => JSON.stringify(edit) !== JSON.stringify(toEdit(liquidation.items[i])));

  const update = (index: number, patch: Partial<ReferenceEdit>) =>
    setEdits((previous) => previous.map((edit, i) => (i === index ? { ...edit, ...patch } : edit)));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving || changed.length === 0) return;
    setError("");
    setSaving(true);
    try {
      await liquidationService.editReferences(liquidation.liquidationId, changed);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the changes. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-4xl max-h-[90dvh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Edit references</DialogTitle>
          <DialogDescription>
            {liquidation.controlNo || "Other liquidation"} · {liquidation.requesterName} · {liquidation.items.length} receipt(s).
            Gross amounts and totals stay the same.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} noValidate className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="flex-1 space-y-3 overflow-y-auto pr-1">
            {liquidation.items.map((item, index) => {
              const edit = edits[index];
              const money = previewMoney(item, edit.vatApplied);
              const id = `reference-${item.receiptItemId}`;
              return (
                <fieldset key={item.receiptItemId} disabled={saving} className="space-y-3 rounded-lg border p-3">
                  <legend className="px-1 text-sm font-semibold">{index + 1}. {item.description}</legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span>{item.particulars || item.category}</span>
                    <span>Gross {peso(money.gross)}</span>
                    <span>VAT {peso(money.vat)}</span>
                    <span>Net {peso(money.net)}</span>
                    {item.receiptImageUrl
                      ? <a href={item.receiptImageUrl} target="_blank" rel="noreferrer" className="underline">View receipt</a>
                      : <span>No image</span>}
                  </div>
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    <div className="space-y-1">
                      <Label htmlFor={`${id}-date`} className="text-xs">Receipt date</Label>
                      <Input id={`${id}-date`} type="date" value={edit.date} onChange={(e) => update(index, { date: e.target.value })} />
                    </div>
                    {TEXT_INPUTS.map(([key, label]) => (
                      <div key={key} className={`space-y-1 ${key === "address" ? "col-span-2" : ""}`}>
                        <Label htmlFor={`${id}-${key}`} className="text-xs">{label}</Label>
                        <Input id={`${id}-${key}`} value={edit[key]} onChange={(e) => update(index, { [key]: e.target.value })} />
                      </div>
                    ))}
                    <div className="flex items-center gap-2 self-end pb-2">
                      <Switch id={`${id}-vat`} checked={edit.vatApplied} onCheckedChange={(vatApplied) => update(index, { vatApplied })} />
                      <Label htmlFor={`${id}-vat`} className="text-xs">VAT 12%</Label>
                    </div>
                  </div>
                </fieldset>
              );
            })}
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs text-muted-foreground">{changed.length} receipt(s) changed</span>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving || changed.length === 0}>
              {saving && <Loader2 className="mr-2 size-4 animate-spin" />}{saving ? "Saving…" : "Save Changes"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
