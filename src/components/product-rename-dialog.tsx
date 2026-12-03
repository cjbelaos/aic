"use client";

import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import productRenameService from "@/lib/services/product-rename.service";
import type { NameCopy, NameCopyKind, RenamePlan, RenameRowResult } from "@/lib/productRename/types";

const KIND_LABELS: Record<NameCopyKind, string> = {
  purchaseRequestItem: "Purchase Requests",
  deliveryItem: "Delivery Receipts",
  quotationDetail: "Quotations",
  purchaseOrderItem: "Purchase Orders",
  salesOrderItem: "Sales Orders",
  proformaItem: "Proforma Invoices",
};

const STATUS_LABELS: Record<RenameRowResult["status"], string> = {
  ok: "Will rename", noop: "No change", needs_stock_confirm: "Has stock", blocked: "Blocked",
};

function errorMessage(error: unknown, fallback: string): string {
  const response = (error as { response?: { data?: { error?: string } } }).response;
  return response?.data?.error || (error instanceof Error ? error.message : fallback);
}

/** "Delivery Receipts: DR 10, DR 12 · Sales Orders: AIC-SO-1" */
function summarize(copies: NameCopy[]): string {
  const groups = new Map<NameCopyKind, Set<string>>();
  for (const copy of copies) groups.set(copy.kind, (groups.get(copy.kind) ?? new Set()).add(copy.documentNo));
  return [...groups].map(([kind, docs]) => `${KIND_LABELS[kind]}: ${[...docs].join(", ")}`).join(" · ");
}

interface Props { open: boolean; onClose: () => void; onDone?: () => void }

export function ProductRenameDialog(props: Props) {
  // Mounting the body only while open resets the form each time.
  return (
    <Dialog open={props.open} onOpenChange={(value) => { if (!value) props.onClose(); }}>
      {props.open ? <RenameBody {...props} /> : null}
    </Dialog>
  );
}

function RenameBody({ onClose, onDone }: Props) {
  const [text, setText] = useState("");
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [plan, setPlan] = useState<RenamePlan | null>(null);
  const [previewedText, setPreviewedText] = useState("");
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [failures, setFailures] = useState<string[]>([]);

  const runPreview = async (nextConfirmed: string[]) => {
    setLoading(true); setError(""); setFailures([]);
    try {
      setPlan(await productRenameService.preview(text, nextConfirmed));
      setPreviewedText(text);
    } catch (err) {
      setPlan(null); setError(errorMessage(err, "Failed to preview the rename."));
    } finally {
      setLoading(false);
    }
  };

  const toggleConfirm = (code: string, on: boolean) => {
    const next = on ? [...confirmed, code] : confirmed.filter((c) => c.toLowerCase() !== code.toLowerCase());
    setConfirmed(next);
    void runPreview(next);
  };

  const counts = useMemo(() => {
    const result = { ok: 0, noop: 0, needs_stock_confirm: 0, blocked: 0 };
    for (const row of plan?.rows ?? []) result[row.status]++;
    return result;
  }, [plan]);

  const stale = plan !== null && previewedText !== text;
  const close = () => { if (!working) onClose(); };

  const apply = async () => {
    setWorking(true); setError("");
    try {
      const result = await productRenameService.apply(text, confirmed);
      onDone?.();
      if (result.status === "completed") {
        toast.success(`Renamed ${result.renamed} product(s).`);
        onClose();
        return;
      }
      // Keep the list on screen: running the same list again finishes whatever is left.
      toast.warning(`Renamed ${result.renamed} product(s); some documents need attention.`);
      setFailures(result.failures);
      setPlan(null);
    } catch (err) {
      setError(errorMessage(err, "Failed to rename the products."));
    } finally {
      setWorking(false);
    }
  };

  return (
    <DialogContent
      onInteractOutside={(event) => { if (working) event.preventDefault(); }}
      onEscapeKeyDown={(event) => { if (working) event.preventDefault(); }}
      className="sm:max-w-3xl max-h-[90vh] overflow-y-auto"
    >
      <DialogHeader>
        <DialogTitle>Bulk rename products</DialogTitle>
        <DialogDescription>
          One line per product: <span className="font-mono">product code, new name</span> (Excel paste works too).
          The new name is also applied to every document that still shows the old name. Stock and product codes are not changed.
          To merge two duplicate products, use Delete → Replace instead.
        </DialogDescription>
      </DialogHeader>

      <Textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={"VALVE-A, SEMI AUTO REPROCESSING SOLENOID VALVE 220V\nVALVE-B, ANOTHER PRODUCT NAME"}
        className="min-h-32 font-mono text-xs"
        disabled={working}
      />
      <div>
        <Button variant="outline" onClick={() => void runPreview(confirmed)} disabled={loading || working || !text.trim()}>
          {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Preview
        </Button>
      </div>

      {plan && (
        <div className="space-y-3 rounded-md border p-3">
          <p className="text-sm">
            {counts.ok} will be renamed · {counts.noop} unchanged · {counts.needs_stock_confirm} need stock confirmation · {counts.blocked} blocked (skipped)
          </p>
          <ul className="space-y-2">
            {plan.rows.map((row, index) => (
              <li key={`${row.row.line}-${index}`} className="rounded border p-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">{row.row.code || "(no code)"}</span>
                  <Badge variant={row.status === "blocked" ? "destructive" : row.status === "ok" ? "default" : "secondary"}>{STATUS_LABELS[row.status]}</Badge>
                  <span className="text-muted-foreground">{row.oldName || "—"}</span>
                  <span>→</span>
                  <span className="font-medium">{row.newName || "—"}</span>
                </div>
                {row.reason && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{row.reason}</p>}
                {row.status === "needs_stock_confirm" && (
                  <label className="mt-1 flex items-center gap-2 text-xs">
                    <Checkbox checked={confirmed.some((c) => c.toLowerCase() === row.row.code.trim().toLowerCase())} onCheckedChange={(value) => toggleConfirm(row.row.code.trim(), value === true)} />
                    Rename anyway (stock stays as is)
                  </label>
                )}
                {row.status === "ok" && (
                  <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                    <p>{row.changes.length ? `Also updates ${summarize(row.changes)}` : "No documents use the old name."}</p>
                    {row.kept.length > 0 && <p>Kept (custom text): {summarize(row.kept)}</p>}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {stale && <p className="text-xs text-amber-700 dark:text-amber-400">The list changed since the preview. Preview again before applying.</p>}
        </div>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}
      {failures.length > 0 && (
        <div className="space-y-1 rounded-md border border-amber-500 p-3 text-sm">
          <p className="font-medium">Some of the rename is not finished. Fix these, then press Preview and rename again with the same list:</p>
          <ul className="list-disc pl-5 text-xs">{failures.map((failure, index) => <li key={index}>{failure}</li>)}</ul>
        </div>
      )}

      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={close} disabled={working}>Cancel</Button>
        <Button onClick={apply} disabled={working || loading || !plan || stale || counts.ok === 0}>
          {working && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {counts.ok ? `Rename ${counts.ok} product(s)` : "Rename"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
