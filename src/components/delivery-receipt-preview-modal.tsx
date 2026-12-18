"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { isAxiosError } from "axios";
import { BusinessDocumentPrintFrame, type BusinessDocumentPrintHandle } from "./business-document-print-frame";
import { DeliveryReceiptPrintDocument } from "./delivery-receipt-print-document";
import { defaultDeliveryReceiptPrintForm, type DeliveryReceiptPrintForm } from "@/lib/deliveryPrintForm";
import { Printer, Save, Loader2, ExternalLink, FileText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import deliveryService from "@/lib/services/delivery.service";
import { DeliveryReceiptResponse } from "@/types/deliveryReceipt";
import { resolveUserSignatureUrls, type UserSignatureUrls } from "@/lib/userSignatures";

interface Props {
  dr: DeliveryReceiptResponse | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onSaved?: () => void;
  invoiceAction?: ReactNode;
}

export function DeliveryReceiptPreviewModal({ dr: initialDr, open, onOpenChange, onSaved, invoiceAction }: Props) {
  const printFrame = useRef<BusinessDocumentPrintHandle>(null);
  const [legacy, setLegacy] = useState(
    () => initialDr?.previewFormat === "legacy" && Boolean(initialDr.pdfBase64 || initialDr.printUrl),
  );
  // Golden East DRs default to their letterhead; the choice lasts while the preview is open.
  const [form, setForm] = useState<DeliveryReceiptPrintForm>(() => defaultDeliveryReceiptPrintForm(initialDr ?? {}));
  const [printSaving, setPrintSaving] = useState(false);
  const [driveSaving, setDriveSaving] = useState(false);
  const [signatureUrls, setSignatureUrls] = useState<UserSignatureUrls>({});
  const [saved, setSaved] = useState<{ source: DeliveryReceiptResponse; value: DeliveryReceiptResponse } | null>(null);
  const dr = saved?.source === initialDr ? saved.value : initialDr;

  useEffect(() => {
    if (!dr) return;
    resolveUserSignatureUrls([dr.preparedBy, dr.deliveredBy]).then(setSignatureUrls).catch(() => setSignatureUrls({}));
  }, [dr]);

  if (!dr) return null;
  const hasPreviousFormat = Boolean(dr.pdfBase64 || dr.printUrl);
  const isDraft = dr.status === "draft" || dr.drNumber <= 0;

  const handlePrint = async () => {
    setPrintSaving(true);
    try {
      await printFrame.current?.print();
      // The browser cannot tell us whether the user printed or cancelled.
    } catch {
      toast.error("Unable to prepare the receipt. Please reopen the preview and try again.");
    } finally {
      setPrintSaving(false);
    }
  };

  const handleSaveToDrive = async () => {
    setDriveSaving(true);
    try {
      const { generateDeliveryReceiptPdfBase64 } = await import("@/lib/deliveryReceiptPdf");
      const latest = await deliveryService.getPreview(dr.drNumber);
      const pdfBase64 = await generateDeliveryReceiptPdfBase64(latest, form);
      const result = await deliveryService.savePdfToDrive(
        dr.drNumber,
        latest.companyName,
        latest.date,
        pdfBase64,
      );
      setSaved({ source: initialDr!, value: { ...latest, driveFileLink: result.fileLink } });
      onSaved?.();
      toast.success("Delivery Receipt PDF saved to Google Drive.", {
        action: {
          label: "Open",
          onClick: () => window.open(result.fileLink, "_blank"),
        },
      });
    } catch (err: unknown) {
      toast.error(
        (isAxiosError(err) ? err.response?.data?.error : undefined) ||
          (err instanceof Error ? err.message : undefined) ||
          "Failed to save DR PDF to Drive.",
      );
    } finally {
      setDriveSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] sm:max-w-none h-[92dvh] max-h-[92dvh] p-3 sm:p-6 flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between pr-6">
            <span className="text-lg font-bold">
              Delivery Receipt —{" "}
              {dr.drNumber > 0 ? `DR #${dr.drNumber}` : "Draft DR"}
            </span>
            <span className="max-w-full break-words text-sm font-medium text-muted-foreground">
              {dr.companyName}
            </span>
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p className="mr-auto text-muted-foreground">{isDraft ? "Draft receipt. Review items before issuing." : "Review the saved receipt before printing or updating Drive."}</p>
          {hasPreviousFormat && <Button variant="outline" size="sm" disabled={printSaving || driveSaving} onClick={() => setLegacy(!legacy)}>
            {legacy ? "Use current A4 format" : "View previous format"}
          </Button>}
          {!legacy && defaultDeliveryReceiptPrintForm(dr) === "golden-east" && (
            <Button variant="outline" size="sm" disabled={printSaving || driveSaving} onClick={() => setForm(form === "golden-east" ? "aerich" : "golden-east")}>
              {form === "golden-east" ? "Use Aerich format" : "Use Golden East format"}
            </Button>
          )}
        </div>
        <div className="dr-preview-actions flex shrink-0 flex-wrap items-center gap-2 [&>button]:h-auto [&>button]:whitespace-normal">
          {legacy && dr.printUrl && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => window.open(dr.printUrl, "_blank")}
            >
              <ExternalLink className="mr-1.5 h-4 w-4" />
              Open previous template
            </Button>
          )}
          {dr.driveFileLink && <Button variant="outline" size="sm" onClick={() => window.open(dr.driveFileLink, "_blank", "noopener,noreferrer")}><ExternalLink className="mr-1.5 h-4 w-4" />Open in Drive</Button>}
          <Button
            size="sm"
            onClick={handlePrint}
            disabled={legacy || printSaving || driveSaving}
          >
            {printSaving ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <Printer className="mr-1.5 h-4 w-4" />
            )}
            {printSaving ? "Preparing..." : "Print"}
          </Button>
          {!isDraft && <Button
            size="sm"
            onClick={handleSaveToDrive}
            disabled={legacy || printSaving || driveSaving}
            variant="outline"
          >
            {driveSaving ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <Save className="mr-1.5 h-4 w-4" />
            )}
            {dr.driveFileLink ? "Update Drive PDF" : "Save to Drive"}
          </Button>}
          {invoiceAction ?? (invoiceAction === undefined && !isDraft && <Button asChild variant="outline" size="sm"><a href={`/dashboard/service-invoices?viewDR=${dr.drNumber}`}><FileText className="h-4 w-4" />View linked invoices</a></Button>)}
        </div>
        {/* PDF Preview Container */}
        <div className="dr-preview-document flex-1 min-h-48 w-full my-2 border rounded-md overflow-hidden bg-muted/20">
          {legacy ? (
            <iframe src={dr.pdfBase64 ? `data:application/pdf;base64,${dr.pdfBase64}` : dr.printUrl} className="w-full h-full border-none" title="Previous Delivery Receipt format" />
          ) : (
            <BusinessDocumentPrintFrame ref={printFrame} title={`Delivery Receipt ${dr.drNumber}`}><DeliveryReceiptPrintDocument dr={dr} signatureUrls={signatureUrls} form={form} /></BusinessDocumentPrintFrame>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
