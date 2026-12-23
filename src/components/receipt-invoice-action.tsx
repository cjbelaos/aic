"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, FilePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { isNoChargeDelivery } from "@/lib/deliveryReference";
import type { DeliveryReceiptSummary } from "@/types/deliveryReceipt";
import serviceInvoiceService from "@/lib/services/service-invoice.service";

type InvoiceReceipt = Pick<DeliveryReceiptSummary, "drNumber" | "companyName" | "status" | "noChargeReason">;

function canCreateInvoice(receipt: InvoiceReceipt) {
  return receipt.drNumber > 0 && ["created", "printed", "completed"].includes(receipt.status) && !isNoChargeDelivery(receipt);
}

export function useReceiptInvoices() {
  const router = useRouter();
  /* SI lookup: drNumber → list of linked ServiceInvoice summaries */
  const [siLookup, setSiLookup] = useState<Map<number, Awaited<ReturnType<typeof serviceInvoiceService.getAll>>> | null>(null);
  const [invoiceLookupError, setInvoiceLookupError] = useState(false);

  const loadLinkedInvoices = useCallback(() => {
    void serviceInvoiceService
      .getAll()
      .then((sis) => {
        const map = new Map<number, typeof sis>();
        for (const si of sis) {
          if (!si.drNumber) continue;
          const list = map.get(si.drNumber) || [];
          list.push(si);
          map.set(si.drNumber, list);
        }
        setSiLookup(map);
        setInvoiceLookupError(false);
      })
      .catch(() => setInvoiceLookupError(true));
  }, []);

  useEffect(() => {
    loadLinkedInvoices();
  }, [loadLinkedInvoices]);

  const invoiceAction = useCallback((receipt: InvoiceReceipt, inline = false) => {
    if (receipt.drNumber <= 0 || receipt.status === "draft") return null;
    if (!siLookup) {
      if (!canCreateInvoice(receipt)) return null;
      return invoiceLookupError
        ? inline ? <span className="text-xs text-muted-foreground">Lookup unavailable</span> : <Button variant="ghost" size="sm" onClick={loadLinkedInvoices}>Retry invoice lookup</Button>
        : <span role="status" className="text-xs text-muted-foreground">Checking invoices…</span>;
    }
    const linked = siLookup.get(receipt.drNumber) ?? [];
    const active = linked.filter(invoice => invoice.status !== "cancelled" && invoice.status !== "deleted");
    const linkedHref = `/dashboard/service-invoices?viewDR=${receipt.drNumber}`;
    const linkedLabel = inline ? `${linked.length} linked` : "View linked invoices";
    return (
      <div className={`flex flex-wrap items-center ${inline ? "gap-1" : "gap-2"}`}>
        {inline && active[0] && (linked.length === 1
          ? <Badge asChild variant="secondary"><a href={linkedHref} aria-label={`View linked invoice ${active[0].invoiceNo}`}>{active[0].invoiceNo}</a></Badge>
          : <Badge variant="secondary">{active[0].invoiceNo}</Badge>)}
        {linked.length > 0 && !(inline && linked.length === 1 && active.length === 1) && <Button asChild variant="outline" size="sm"><a href={linkedHref}>{!inline && <ExternalLink className="mr-1.5 h-4 w-4" />}{linkedLabel}</a></Button>}
        {(!inline || active.length === 0) && canCreateInvoice(receipt) && (
          <Button variant="outline" size="sm" aria-label={inline ? `Create Service Invoice for DR ${receipt.drNumber}` : undefined} title={inline ? "Create Service Invoice" : undefined} onClick={() => {
            sessionStorage.setItem("siPrefill", JSON.stringify({ drNumber: receipt.drNumber, companyName: receipt.companyName }));
            router.push("/dashboard/service-invoices");
          }}>{!inline && <FilePlus className="mr-1.5 h-4 w-4" />}{inline ? "+ Invoice" : active.length > 0 ? "Create another invoice" : "Create Service Invoice"}</Button>
        )}
      </div>
    );
  }, [invoiceLookupError, loadLinkedInvoices, router, siLookup]);

  return { siLookup, invoiceAction, invoiceLookupError, loadLinkedInvoices };
}

// Standalone previews have no receipt register to supply the invoice lookup.
export function ReceiptInvoiceAction({ receipt }: { receipt: InvoiceReceipt }) {
  const { invoiceAction } = useReceiptInvoices();
  return invoiceAction(receipt);
}
