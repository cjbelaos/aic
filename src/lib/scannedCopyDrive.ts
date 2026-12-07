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
  if (!fileId || process.env.DATA_BACKEND === "postgres") return undefined;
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

export function noDateWarning(label: string): string {
  return `Scan saved, but the ${label} has no date, so its file is named with today's date.`;
}
