"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  Share2,
  Printer,
  Loader2,
  Download,
  ImageIcon,
  Eye,
  CheckCircle2,
  MessageSquareWarning,
  XCircle,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { printLiquidation } from "@/lib/liquidation-print";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmRejectDialog } from "@/components/ui/confirm-reject-dialog";
import LiquidationPrintDocument, {
  type LiquidationFtiComparison,
} from "@/components/liquidation-print-document";
import { getApprovalBlockError } from "@/lib/liquidation-validation";
import ReceiptReviewPanel from "@/components/receipt-review-panel";
import { toReviewReceipt } from "@/lib/receipt-review";
import { NonVatReview, type NonVatReviewProps } from "@/components/liquidation-non-vat-review";
import type { ReceiptItemInput } from "@/types/liquidation";

interface LiquidationPreviewModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  controlNo: string;
  fullName: string;
  items: ReceiptItemInput[];
  categories: string[];
  miscLookup?: Map<string, string>;
  advances: number;
  /** FTI totals for the print document's comparison row. */
  fti?: LiquidationFtiComparison | null;
  onDownloadPdf?: () => void;
  downloadingPdf?: boolean;
  onDownloadImage?: () => void;
  downloadingImage?: boolean;
  readOnly?: boolean;
  // ── Approval actions (mirrors the FTI preview modal) ──
  approvalActions?: {
    onApprove: (comment: string) => void;
    onRequestChange: (comment: string) => void;
    onReject: (comment: string) => void;
    actionInProgress?: boolean;
    /** Stored receipts, for the one-by-one Non-VAT decisions. */
    nonVat: NonVatReviewProps;
  };
  approvalComment?: string;
  approvalStatus?: string;
  // ── Approval display on the printed document (mirrors FTIPreviewModal) ──
  approvedBy?: string;
  approvedBySignatureUrl?: string;
}

export default function LiquidationPreviewModal({
  open,
  onOpenChange,
  controlNo,
  fullName,
  items,
  categories,
  miscLookup,
  advances,
  fti,
  onDownloadPdf,
  downloadingPdf = false,
  onDownloadImage,
  downloadingImage = false,
  readOnly = false,
  approvalActions,
  approvalComment,
  approvalStatus,
  approvedBy,
  approvedBySignatureUrl,
}: LiquidationPreviewModalProps) {
  const documentRef = useRef<HTMLDivElement>(null);
  const [reviewIndex, setReviewIndex] = useState<number | null>(null);
  const storedReceipts = approvalActions?.nonVat.receipts;
  // Approvers check the stored receipts; everyone else checks the items shown in the document.
  const reviewReceipts = useMemo(
    () => storedReceipts
      ? storedReceipts.map((it) => toReviewReceipt(it, it.receiptItemId))
      : items.map((it, i) => toReviewReceipt(it, String(i))),
    [storedReceipts, items],
  );
  const canCheckReceipts = approvalActions
    ? reviewReceipts.length > 0
    : reviewReceipts.some((r) => r.driveUrl || r.imageSrc);
  const approvalBlock = approvalActions ? getApprovalBlockError(approvalActions.nonVat.receipts) : null;
  // Scale only the preview wrapper; the document retains its print dimensions.
  const fitPreview = useCallback((container: HTMLDivElement | null) => {
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => {
      const preview = documentRef.current;
      if (preview) preview.style.zoom = String(Math.min(1, entry.contentRect.width / 794));
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareFile, setShareFile] = useState<File | null>(null);
  const [preparingShare, setPreparingShare] = useState(false);
  const [sharing, setSharing] = useState(false);
  const shareAttempt = useRef(0);
  const prepareShare = async () => {
    const element = documentRef.current?.querySelector<HTMLElement>(".liquidation-document");
    if (!element) return;
    const attempt = ++shareAttempt.current;
    setShareFile(null);
    setShareOpen(true);
    setPreparingShare(true);
    // Capture at full resolution rather than at the mobile preview's zoom level.
    const container = document.createElement("div");
    container.style.cssText = "position:fixed;left:-10000px;top:0;width:794px";
    container.setAttribute("aria-hidden", "true");
    const copy = element.cloneNode(true) as HTMLElement;
    copy.removeAttribute("id");
    container.appendChild(copy);
    document.body.appendChild(container);
    try {
      const { generateLiquidationPdf } = await import("@/lib/liquidation-print");
      const blob = await generateLiquidationPdf(copy);
      if (shareAttempt.current !== attempt) return;
      const reference = (controlNo || "draft").replace(/[^a-zA-Z0-9_-]/g, "_");
      setShareFile(new File([blob], `LIQUIDATION_${reference}.pdf`, { type: "application/pdf" }));
    } catch {
      if (shareAttempt.current === attempt) {
        setShareOpen(false);
        toast.error("Unable to prepare the liquidation for sharing. Please try again.");
      }
    } finally {
      container.remove();
      if (shareAttempt.current === attempt) setPreparingShare(false);
    }
  };
  const canShareFile = !!shareFile && typeof navigator !== "undefined"
    && !!navigator.share && !!navigator.canShare?.({ files: [shareFile] });
  const handleShare = async () => {
    if (!shareFile) return;
    if (!canShareFile) {
      const url = URL.createObjectURL(shareFile);
      const link = document.createElement("a");
      link.href = url;
      link.download = shareFile.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast.success("PDF downloaded. Attach it in your preferred messaging app.");
      return;
    }
    setSharing(true);
    try {
      // Invoke directly from this click: PDF generation can outlast user activation.
      await navigator.share({ files: [shareFile], title: "Expense Liquidation" });
      setShareOpen(false);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        toast.error("Unable to share the PDF. You can use Download PDF and attach it manually.");
      }
    } finally {
      setSharing(false);
    }
  };
  const [printing, setPrinting] = useState(false);
  const handlePrint = async () => {
    const element = documentRef.current?.querySelector<HTMLElement>(".liquidation-document");
    if (!element) return;
    setPrinting(true);
    try {
      await printLiquidation(element);
    } catch {
      toast.error("Unable to open the print dialog. Please try again.");
    } finally {
      setPrinting(false);
    }
  };
  const [comment, setComment] = useState("");
  const [rejectConfirmationOpen, setRejectConfirmationOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-6xl w-[95vw] max-h-[92vh] flex flex-col gap-3 p-4 sm:p-6 overflow-hidden">
        <DialogHeader className="pb-2 border-b">
          <DialogTitle>
            {readOnly ? "Liquidation Details" : "Preview Expense Liquidation"}
          </DialogTitle>
        </DialogHeader>

        {/* ── Scrollable Document Container ── */}
        <div ref={fitPreview} className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto rounded-md bg-muted/40 p-2 sm:p-4">
          <div ref={documentRef} className="w-[794px] mx-auto">
          <LiquidationPrintDocument
            controlNo={controlNo}
            fullName={fullName}
            items={items}
            categories={categories}
            miscLookup={miscLookup}
            advances={advances}
            fti={fti}
            id="liquidation-preview-content"
            approvedBy={approvedBy}
            approvedBySignatureUrl={approvedBySignatureUrl}
          />
          </div>
        </div>

        {/* ── Actions ── */}
        {(
          <DialogFooter className="flex flex-col items-stretch gap-3 pt-3 border-t">
            <div className="flex flex-wrap items-center justify-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
              {canCheckReceipts && (
                <Button variant="outline" onClick={() => setReviewIndex(0)}>
                  <Eye className="mr-2 h-4 w-4" />
                  Check receipts ({reviewReceipts.length})
                </Button>
              )}
              <Button onClick={handlePrint} disabled={printing}>
                {printing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Printer className="mr-2 h-4 w-4" />}
                Print
              </Button>
              {onDownloadPdf && (
                <Button variant="outline" onClick={prepareShare} disabled={preparingShare || sharing}>
                  <Share2 className="mr-2 h-4 w-4" />
                  Share
                </Button>
              )}
              {onDownloadPdf && (
                <Button
                  variant="outline"
                  onClick={onDownloadPdf}
                  disabled={downloadingPdf}
                >
                  {downloadingPdf ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="mr-2 h-4 w-4" />
                  )}
                  Download PDF
                </Button>
              )}
              {onDownloadImage && (
                <Button
                  variant="outline"
                  onClick={onDownloadImage}
                  disabled={downloadingImage}
                >
                  {downloadingImage ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <ImageIcon className="mr-2 h-4 w-4" />
                  )}
                  Download as Image
                </Button>
              )}
            </div>

            {approvalActions && (
              <NonVatReview
                {...approvalActions.nonVat}
                onViewReceipt={(receiptItemId) => {
                  const position = reviewReceipts.findIndex((r) => r.key === receiptItemId);
                  if (position >= 0) setReviewIndex(position);
                }}
              />
            )}

            {/* ── Approval action area ── */}
            {approvalActions && (
              <div className="w-full">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                  <div className="space-y-1.5">
                    <Label htmlFor="liquidation-approval-comment">
                      Comment{" "}
                      <span className="text-xs text-muted-foreground">
                        (required for Request for Change)
                      </span>
                    </Label>
                    <Input
                      id="liquidation-approval-comment"
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      placeholder="Type your comments for the requester..."
                      disabled={approvalActions?.actionInProgress}
                    />
                  </div>
                  <div className="flex flex-wrap items-start justify-end gap-2 pt-5">
                    <Button
                      variant="default"
                      className="bg-green-600 hover:bg-green-700"
                      onClick={() => approvalActions?.onApprove(comment)}
                      disabled={approvalActions?.actionInProgress || Boolean(approvalBlock)}
                    >
                      {approvalActions?.actionInProgress ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="mr-2 h-4 w-4" />
                      )}
                      Approve
                    </Button>
                    <Button
                      variant="outline"
                      className="text-amber-600 border-amber-300 hover:bg-amber-50"
                      onClick={() => approvalActions?.onRequestChange(comment)}
                      disabled={approvalActions?.actionInProgress}
                    >
                      {approvalActions?.actionInProgress ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <MessageSquareWarning className="mr-2 h-4 w-4" />
                      )}
                      Request for Change
                    </Button>
                    <Button
                      variant="destructive"
                      onClick={() => setRejectConfirmationOpen(true)}
                      disabled={approvalActions?.actionInProgress}
                    >
                      {approvalActions?.actionInProgress ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <XCircle className="mr-2 h-4 w-4" />
                      )}
                      Reject
                    </Button>
                    {approvalBlock && (
                      <p className="w-full text-right text-xs text-amber-700">Approve is unavailable. {approvalBlock}</p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </DialogFooter>
        )}

        {/* ── Approval info (shown to requester / read-only viewers) ── */}
        {approvalStatus && (
          <div className="pt-2 border-t text-sm text-muted-foreground">
            Status:{" "}
            <span className="font-semibold text-foreground">
              {approvalStatus}
            </span>
            {approvalComment && (
              <span className="block mt-1">
                Approver comment: <em>{approvalComment}</em>
              </span>
            )}
          </div>
        )}
      </DialogContent>
      <Dialog open={shareOpen && open} onOpenChange={(nextOpen) => {
        setShareOpen(nextOpen);
        if (!nextOpen) {
          shareAttempt.current += 1;
          setPreparingShare(false);
          setShareFile(null);
        }
      }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Share Expense Liquidation</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {preparingShare
              ? "Preparing your liquidation PDF?"
              : canShareFile
                ? "Choose a supported app from your device?s share menu, such as Messenger, WhatsApp or Viber."
                : "Download the PDF, then attach it in Facebook, Messenger, WhatsApp, Viber or your preferred app."}
          </p>
          {shareFile && <p className="break-all text-sm">{shareFile.name}</p>}
          <DialogFooter>
            <Button onClick={handleShare} disabled={!shareFile || preparingShare || sharing}>
              {preparingShare || sharing
                ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                : canShareFile
                  ? <Share2 className="mr-2 h-4 w-4" />
                  : <Download className="mr-2 h-4 w-4" />}
              {preparingShare ? "Preparing PDF?" : canShareFile ? "Share PDF" : "Download PDF to share"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ReceiptReviewPanel
        receipts={reviewReceipts}
        index={reviewIndex}
        onIndexChange={setReviewIndex}
        onClose={() => setReviewIndex(null)}
      />
      <ConfirmRejectDialog
        open={rejectConfirmationOpen}
        onClose={() => setRejectConfirmationOpen(false)}
        onConfirm={() => approvalActions?.onReject(comment)}
      />
    </Dialog>
  );
}
