"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, FileText, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { clampIndex, type ReviewReceipt } from "@/lib/receipt-review";

interface ReceiptReviewPanelProps {
  receipts: ReviewReceipt[];
  /** Index of the open receipt; null when closed. */
  index: number | null;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

const peso = (amount: number) =>
  `₱${amount.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words font-medium">{value || "—"}</dd>
    </div>
  );
}

/** Read-only check of one receipt: the photo beside what was entered for it. */
export default function ReceiptReviewPanel({ receipts, index, onIndexChange, onClose }: ReceiptReviewPanelProps) {
  const isMobile = useIsMobile();
  const current = index === null ? -1 : clampIndex(index, receipts.length);
  const receipt = current >= 0 ? receipts[current] : null;

  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [failedSrc, setFailedSrc] = useState("");
  const [natural, setNatural] = useState<{ src: string; width: number; height: number } | null>(null);
  const receiptKey = receipt?.key;

  // Reset zoom and rotation when the reviewer moves to another receipt.
  const [shownKey, setShownKey] = useState(receiptKey);
  if (shownKey !== receiptKey) {
    setShownKey(receiptKey);
    setZoom(1);
    setRotation(0);
  }

  // The list emptied while the panel was open (e.g. the last item was deleted).
  useEffect(() => {
    if (index !== null && receipts.length === 0) onClose();
  }, [index, receipts.length, onClose]);

  if (!receipt) return null;

  const imageFailed = failedSrc === receipt.imageSrc;
  const showImage = Boolean(receipt.imageSrc) && receipt.isImage && !imageFailed;

  // A CSS rotation does not change layout size, so a sideways receipt would overflow the
  // scroll box. Once the size is known, give the box the rotated shape and centre the image in it.
  const size = natural && natural.src === receipt.imageSrc ? natural : null;
  const sideways = rotation % 180 !== 0;
  const boxStyle: React.CSSProperties = { width: `${zoom * 100}%` };
  const imageStyle: React.CSSProperties = { width: "100%", maxWidth: "none" };
  if (size) {
    boxStyle.aspectRatio = sideways ? `${size.height} / ${size.width}` : `${size.width} / ${size.height}`;
    Object.assign(imageStyle, {
      position: "absolute",
      left: "50%",
      top: "50%",
      width: sideways ? `${(size.width / size.height) * 100}%` : "100%",
      transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
    });
  } else {
    imageStyle.transform = `rotate(${rotation}deg)`;
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent
        side={isMobile ? "bottom" : "right"}
        className="gap-0 p-0 max-sm:h-[92vh] sm:w-[28rem] sm:max-w-[28rem]"
      >
        <SheetHeader className="flex-row items-center justify-between gap-2 border-b p-3 pr-12">
          <div>
            <SheetTitle className="text-base">Receipt {current + 1} of {receipts.length}</SheetTitle>
            <SheetDescription className="sr-only">Receipt image and the details entered for it.</SheetDescription>
          </div>
          <div className="flex gap-1">
            <Button
              type="button" size="icon" variant="outline" className="h-8 w-8"
              aria-label="Previous receipt" disabled={current <= 0}
              onClick={() => onIndexChange(current - 1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              type="button" size="icon" variant="outline" className="h-8 w-8"
              aria-label="Next receipt" disabled={current >= receipts.length - 1}
              onClick={() => onIndexChange(current + 1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-[40%] flex-1 overflow-auto bg-muted/40 [touch-action:pan-x_pan-y_pinch-zoom]">
            {showImage ? (
              <>
                <div style={boxStyle} className="relative mx-auto">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  key={receipt.imageSrc}
                  src={receipt.imageSrc}
                  alt="Receipt"
                  onError={() => setFailedSrc(receipt.imageSrc)}
                  onLoad={(e) => setNatural({
                    src: receipt.imageSrc,
                    width: e.currentTarget.naturalWidth,
                    height: e.currentTarget.naturalHeight,
                  })}
                  style={imageStyle}
                  className="block h-auto"
                />
                </div>
                <div className="sticky bottom-2 left-0 flex w-full justify-center gap-1 p-1">
                  <Button type="button" size="icon" variant="secondary" className="h-8 w-8 shadow"
                    aria-label="Zoom out" disabled={zoom <= MIN_ZOOM}
                    onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - 0.5))}>
                    <ZoomOut className="h-4 w-4" />
                  </Button>
                  <Button type="button" size="icon" variant="secondary" className="h-8 w-8 shadow"
                    aria-label="Zoom in" disabled={zoom >= MAX_ZOOM}
                    onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z + 0.5))}>
                    <ZoomIn className="h-4 w-4" />
                  </Button>
                  <Button type="button" size="icon" variant="secondary" className="h-8 w-8 shadow"
                    aria-label="Rotate" onClick={() => setRotation((r) => (r + 90) % 360)}>
                    <RotateCw className="h-4 w-4" />
                  </Button>
                </div>
              </>
            ) : (
              <div className="flex h-full min-h-[10rem] flex-col items-center justify-center gap-3 p-6 text-center">
                <FileText className="h-10 w-10 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  {!receipt.imageSrc
                    ? "No receipt image attached."
                    : "This receipt can't be previewed here. It may be a PDF or a file that failed to load."}
                </p>
                {receipt.driveUrl && (
                  <Button type="button" variant="outline" size="sm" asChild>
                    <a href={receipt.driveUrl} target="_blank" rel="noreferrer">
                      <ExternalLink className="mr-2 h-4 w-4" />
                      Open in Google Drive
                    </a>
                  </Button>
                )}
              </div>
            )}
          </div>

          <dl className="max-h-[45%] space-y-1.5 overflow-y-auto border-t p-3">
            <Detail label="Supplier Name" value={receipt.supplierName} />
            <Detail label="TIN" value={receipt.tin} />
            <Detail label="Address" value={receipt.address} />
            <Detail label="Reference No." value={receipt.refNo} />
            {receipt.numbers.map(({ label, value }) => (
              <Detail key={label} label={`${label} No.`} value={value} />
            ))}
            <Detail label="Date" value={receipt.date} />
            <Detail label="Description" value={receipt.description} />
            <Detail label="Amount" value={peso(receipt.amount)} />
          </dl>
        </div>
      </SheetContent>
    </Sheet>
  );
}
