import type { drive_v3 } from "googleapis";
import { getCompanies } from "@/lib/companySheets";
import { driveFileIdFromLink } from "@/lib/scannedCopyFileName";

/** The name the app shows in the Customer column: company name, else the stored id. */
export async function scanCustomerName(companyId: string): Promise<string> {
  const company = (await getCompanies()).find((c) => c.companyId === companyId || c.id === companyId);
  return company?.companyName || companyId;
}

/**
 * Moves the scan being replaced to the Drive trash (recoverable for 30 days) so the folder holds
 * only the current copy. Never throws: returns a warning instead.
 * `onlyIfNamePrefix` guards legacy links that may point at a generated PDF, not a scan.
 */
export async function trashReplacedScan(
  drive: drive_v3.Drive,
  link: string | undefined,
  options: { onlyIfNamePrefix?: string } = {},
): Promise<string | undefined> {
  const fileId = link ? driveFileIdFromLink(link) : null;
  // Staging keeps the earlier file as it is: it may be the live copy of an imported record.
  if (!fileId || (process.env.DATA_BACKEND === "postgres" && process.env.APP_ENV !== "production")) return undefined;
  try {
    const file = await drive.files.get({ fileId, fields: "name,trashed", supportsAllDrives: true });
    if (file.data.trashed) return undefined;
    if (options.onlyIfNamePrefix && !(file.data.name || "").startsWith(options.onlyIfNamePrefix)) return undefined;
    await drive.files.update({ fileId, requestBody: { trashed: true }, supportsAllDrives: true });
    return undefined;
  } catch (error) {
    console.warn("Could not trash the replaced scan:", error);
    return "Scan saved, but the old scanned copy in Drive could not be moved to the trash.";
  }
}

/** Drive `appProperties` key naming the record a scan was uploaded for. */
export const SERVICE_INVOICE_SCAN_KEY = "serviceInvoiceScan";
// Sales and Service Invoices number independently, so each kind has its own key.
export const SALES_INVOICE_SCAN_KEY = "salesInvoiceScan";
export const DELIVERY_RECEIPT_SCAN_KEY = "deliveryReceiptScan";

/**
 * Trashes earlier uploads for the same record that are still in Drive, such as one that
 * was stored but never saved on the record. Only files tagged by the app qualify, and
 * only older ones, so two uploads running at once cannot trash each other's file.
 */
export async function trashLeftoverScans(
  drive: drive_v3.Drive,
  key: string,
  value: string,
  keep: { id: string; createdTime: string },
): Promise<string | undefined> {
  // Staging keeps earlier files as they are: they may be live copies of imported records.
  if (process.env.DATA_BACKEND === "postgres" && process.env.APP_ENV !== "production") return undefined;
  try {
    const escaped = value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const found = await drive.files.list({
      q: `appProperties has { key='${key}' and value='${escaped}' } and trashed = false`,
      fields: "files(id,createdTime)",
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    for (const file of found.data.files ?? []) {
      if (!file.id || file.id === keep.id || !(String(file.createdTime) < keep.createdTime)) continue;
      await drive.files.update({ fileId: file.id, requestBody: { trashed: true }, supportsAllDrives: true });
    }
    return undefined;
  } catch (error) {
    console.warn("Could not trash leftover scans:", error);
    return "Scan saved, but an earlier upload for it may still be in Drive.";
  }
}

export function noDateWarning(label: string): string {
  return `Scan saved, but the ${label} has no date, so its file is named with today's date.`;
}
