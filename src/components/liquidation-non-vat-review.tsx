"use client";

import { useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { liquidationService } from "@/lib/services/liquidation.service";
import { getIncompleteReceiptError, hasDocumentReference, isNonVatConfirmed } from "@/lib/liquidation-validation";
import type { ReceiptItem } from "@/types/liquidation";

const NUMBERS = [
  ["siNumber", "SI"], ["orNumber", "OR"], ["drNumber", "DR"], ["crNumber", "CR"],
  ["bsNumber", "BI"], ["refNo", "Ref"], ["checkNo", "Check"], ["cvNo", "CV"],
] as const;

const peso = (item: ReceiptItem) =>
  `₱${(item.grossAmount ?? item.amount ?? 0).toLocaleString("en-PH", { minimumFractionDigits: 2 })}`;

const missingInput = (item: ReceiptItem) =>
  getIncompleteReceiptError([item])?.replace(/^Receipt item 1: /, "") || "";

export interface NonVatReviewProps {
  receipts: ReceiptItem[];
  canConfirm: boolean;
  onChanged(receiptItemId: string, by: string, at: string): void;
  onSentBack(): void;
  /** Opens the receipt in the review panel instead of a new tab. */
  onViewReceipt?(receiptItemId: string): void;
}

/** Approver's one-by-one decision on each Non-VAT receipt. The server enforces the rules. */
export function NonVatReview({ receipts, canConfirm, onChanged, onSentBack, onViewReceipt }: NonVatReviewProps) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [sendingBack, setSendingBack] = useState("");
  const [comment, setComment] = useState("");

  const numbered = receipts.map((item, index) => ({ item, number: index + 1, missing: missingInput(item) }));
  const nonVat = numbered.filter(({ item }) => !(Number(item.vat) > 0));
  const incompleteVat = numbered.filter(({ item, missing }) => Number(item.vat) > 0 && missing);
  if (nonVat.length === 0 && incompleteVat.length === 0) return null;
  const confirmedCount = nonVat.filter(({ item, missing }) => !missing && isNonVatConfirmed(item)).length;

  async function run(item: ReceiptItem, action: () => Promise<void>) {
    setBusy((previous) => new Set(previous).add(item.receiptItemId));
    try {
      await action();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to save the decision.");
    } finally {
      setBusy((previous) => {
        const next = new Set(previous);
        next.delete(item.receiptItemId);
        return next;
      });
    }
  }

  const confirm = (item: ReceiptItem) => run(item, async () => {
    const result = await liquidationService.confirmNonVat(item.liquidationId, item.receiptItemId);
    onChanged(item.receiptItemId, result.confirmedBy, result.confirmedAt);
  });

  const sendBack = (item: ReceiptItem) => run(item, async () => {
    await liquidationService.sendBackNonVat(item.liquidationId, item.receiptItemId, comment.trim());
    toast.success("Sent back to the requester.");
    onSentBack();
  });

  return (
    <div className="w-full space-y-2 text-sm">
      {incompleteVat.length > 0 && (
        <ul className="rounded-md border border-destructive/40 p-2 text-xs text-destructive">
          {incompleteVat.map(({ item, number, missing }) => (
            <li key={item.receiptItemId}>Receipt {number} ({item.description}): {missing}</li>
          ))}
        </ul>
      )}
      {nonVat.length > 0 && (
        <details open className="rounded-md border border-warning/40 p-2">
          <summary className="cursor-pointer font-medium">
            Non-VAT receipts: {confirmedCount} of {nonVat.length} confirmed
          </summary>
          {!canConfirm && (
            <p className="mt-1 text-xs text-warning">A manager or above must confirm these before approval.</p>
          )}
          <ul className="mt-2 max-h-[28vh] space-y-2 overflow-y-auto">
            {nonVat.map(({ item, number, missing }) => {
              const numbers = NUMBERS.filter(([key]) => item[key]).map(([key, label]) => `${label} ${item[key]}`);
              const rowBusy = busy.has(item.receiptItemId);
              return (
                <li key={item.receiptItemId} className="space-y-1 border-b pb-2 text-xs last:border-b-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-muted-foreground">#{number}</span>
                    <span>{item.date}</span>
                    <span className="font-medium">{item.description}</span>
                    <span className="text-muted-foreground">{item.supplierName}</span>
                    <span>{peso(item)}</span>
                    {item.nonVatReason
                      ? <span>{item.nonVatReason}</span>
                      : <span className="font-semibold text-destructive">No reason given</span>}
                    {hasDocumentReference(item)
                      ? <span>{numbers.join(", ")}</span>
                      : <span className="font-semibold text-destructive">No number</span>}
                    {item.receiptImageUrl
                      ? onViewReceipt
                        ? <button type="button" className="underline" onClick={() => onViewReceipt(item.receiptItemId)}>View receipt</button>
                        : <a href={item.receiptImageUrl} target="_blank" rel="noreferrer" className="underline">View receipt</a>
                      : <span className="text-muted-foreground">No image</span>}
                    <span className="ml-auto flex items-center gap-2">
                      {!missing && isNonVatConfirmed(item) ? (
                        <span className="flex items-center gap-1 font-semibold text-success">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Confirmed
                        </span>
                      ) : canConfirm && (
                        <>
                          {!missing && (
                            <Button size="sm" className="h-7" disabled={rowBusy} onClick={() => confirm(item)}>
                              {rowBusy && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                              Confirm
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7"
                            disabled={rowBusy}
                            onClick={() => {
                              setSendingBack(item.receiptItemId);
                              setComment("");
                            }}
                          >
                            Send back
                          </Button>
                        </>
                      )}
                    </span>
                  </div>
                  {missing && <p className="text-destructive">{missing}</p>}
                  {canConfirm && sendingBack === item.receiptItemId && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        autoFocus
                        aria-label={`Comment for receipt ${number}`}
                        placeholder="What should the requester fix?"
                        value={comment}
                        onChange={(e) => setComment(e.target.value)}
                        className="h-8 min-w-48 flex-1 text-xs"
                      />
                      <Button size="sm" className="h-8" disabled={rowBusy || !comment.trim()} onClick={() => sendBack(item)}>
                        {rowBusy && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                        Send to requester
                      </Button>
                      <Button size="sm" variant="ghost" className="h-8" disabled={rowBusy} onClick={() => setSendingBack("")}>
                        Cancel
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}
