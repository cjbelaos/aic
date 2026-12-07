import type { ReceiptItem, ReceiptItemInput } from "@/types/liquidation";

export interface ReviewReceipt {
  key: string;
  date: string;
  description: string;
  amount: number;
  supplierName: string;
  tin: string;
  address: string;
  refNo: string;
  numbers: { label: string; value: string }[];
  /** Google Drive viewer link, for the "Open in Google Drive" fallback. */
  driveUrl: string;
  /** URL the panel loads the image from; empty when there is no receipt file. */
  imageSrc: string;
  isImage: boolean;
}

const NUMBER_FIELDS = [
  ["siNumber", "SI"], ["orNumber", "OR"], ["drNumber", "DR"], ["crNumber", "CR"],
  ["bsNumber", "BI"], ["checkNo", "Check"], ["cvNo", "CV"],
] as const;

/** Drive file ID from a `/file/d/{id}/...` or `?id={id}` link; "" when none is found. */
export function driveFileId(url: string | undefined): string {
  if (!url) return "";
  const match = url.match(/drive\.google\.com\/(?:file\/d\/|[^?#]*[?&]id=)([A-Za-z0-9_-]+)/)
    ?? url.match(/[?&]id=([A-Za-z0-9_-]+)/);
  return match && /drive\.google\.com/.test(url) ? match[1] : "";
}

type ReviewSource = Partial<ReceiptItemInput> & Partial<ReceiptItem>;

export function toReviewReceipt(item: ReviewSource, key: string): ReviewReceipt {
  const driveUrl = item.receiptImageUrl || "";
  const fileId = driveFileId(driveUrl);
  return {
    key,
    date: item.date || "",
    description: item.description || "",
    amount: item.grossAmount ?? item.amount ?? 0,
    supplierName: item.supplierName || "",
    tin: item.tin || "",
    address: item.address || "",
    refNo: item.refNo || "",
    numbers: NUMBER_FIELDS.filter(([field]) => item[field]).map(([field, label]) => ({
      label,
      value: String(item[field]),
    })),
    driveUrl,
    imageSrc: item.receiptPreviewUrl || (fileId ? `/api/images/drive/${fileId}` : ""),
    isImage: item.receiptIsImage !== false,
  };
}

/** Keep an index inside the list; -1 when the list is empty. */
export function clampIndex(index: number, length: number): number {
  if (length <= 0) return -1;
  return Math.min(Math.max(index, 0), length - 1);
}
