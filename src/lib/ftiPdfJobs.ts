import { getDatabaseSpreadsheetId, getSheetsClient, getDriveUploadClient } from "@/lib/googleSheets";
import { withFTIWriteLock, isUncertainFTIWrite } from "@/lib/ftiWriteLock";
import { ensureFTIWorkflowSchema, type FTIRow } from "@/lib/ftiRecalculation";
import { getFTIRequestFull, invalidateFTICache } from "@/lib/ftiSheets";
import { getAllMiscellaneous } from "@/lib/miscellaneousSheets";
import { inTransaction, isPostgresBackend, txQuery } from "@/lib/db/postgres";
import { savePdfFile } from "@/lib/drivePdf";
import { sheetRowsForRange } from "@/lib/db/sheetRows";

const folderId = "1Lzr8kqlrZ94RPVwhVfCgt2H6p5nFORzG";
const pending = (row: FTIRow) => row[11] === "PENDING" || row[11] === "FAILED";

async function readRequests(): Promise<FTIRow[]> {
  if (isPostgresBackend()) return sheetRowsForRange("FTIRequests!A2:N");
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  return (await sheets.spreadsheets.values.get({ spreadsheetId, range: "FTIRequests!A2:N" })).data.values ?? [];
}

export async function getFTIPdfJobSummary() {
  const rows = await readRequests();
  return { pending: rows.filter(pending).length, failed: rows.filter(r => r[11] === "FAILED").length };
}

export async function queueFTIPdf(controlNo: string) {
  return withFTIWriteLock(async () => {
    await ensureFTIWorkflowSchema();
    const rows = await readRequests();
    const index = rows.findIndex(r => r[0] === controlNo);
    if (index < 0) throw new Error("FTI request not found.");
    if (isPostgresBackend()) {
      await txQuery(
        "update aic.fti_requests set pdf_status = 'PENDING', pdf_retry_at = null, pdf_attempts = 0 where control_no = $1",
        [controlNo],
      );
      invalidateFTICache();
      return;
    }
    const sheets = await getSheetsClient();
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: await getDatabaseSpreadsheetId(),
      requestBody: { valueInputOption: "RAW", data: [{ range: `FTIRequests!L${index + 2}:N${index + 2}`, values: [["PENDING", "", 0]] }] },
    });
    invalidateFTICache();
  });
}

/** Stores a job's outcome: [pdf status, retry at, attempts], and the new file link when it succeeded. */
async function recordPdfResult(controlNo: string, index: number, state: [string, string, number], link?: string) {
  if (isPostgresBackend()) {
    await txQuery(
      `update aic.fti_requests set pdf_status = nullif($2, ''), pdf_retry_at = nullif($3, '')::timestamptz, pdf_attempts = $4,
         fti_file_link = coalesce($5, fti_file_link) where control_no = $1`,
      [controlNo, ...state, link ?? null],
    );
    return;
  }
  const sheets = await getSheetsClient();
  const data = [{ range: `FTIRequests!L${index + 2}:N${index + 2}`, values: [state] as (string | number)[][] }];
  if (link) data.unshift({ range: `FTIRequests!E${index + 2}`, values: [[link]] });
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: await getDatabaseSpreadsheetId(), requestBody: { valueInputOption: "RAW", data } });
}

/** One job under the FTI lock. On PostgreSQL the lock is a transaction, which needs an actor even from a cron call. */
function underLock<T>(work: () => Promise<T>): Promise<T> {
  return isPostgresBackend() ? inTransaction("system:fti-pdf", () => withFTIWriteLock(work)) : withFTIWriteLock(work);
}

export async function processFTIPdfJobs(limit = 3) {
  let completed = 0, failed = 0;
  const started = Date.now();
  for (let job = 0; job < limit && Date.now() - started < 30_000; job++) {
    const processed = await underLock(async () => {
      if (!isPostgresBackend()) await ensureFTIWorkflowSchema();
      const rows = await readRequests();
      const index = rows.findIndex(r => pending(r) && (!r[12] || Date.parse(String(r[12])) <= Date.now()));
      if (index < 0) return false;
      const row = rows[index];
      try {
        const full = await getFTIRequestFull(String(row[0]), true);
        if (!full) throw new Error("Queued FTI no longer exists.");
        const drive = await getDriveUploadClient();
        let signature: Buffer | undefined;
        if (full.status === "APPROVED" && full.approvedBySignatureUrl) {
          const id = full.approvedBySignatureUrl.match(/^\/api\/images\/drive\/([\w-]+)$/)?.[1];
          if (!id) throw new Error("Unsupported stored FTI signature reference.");
          const image = await drive.files.get({ fileId: id, alt: "media" }, { responseType: "arraybuffer", timeout: 10_000 });
          signature = Buffer.from(image.data as ArrayBuffer);
        }
        // Loaded here, not at the top: the PDF library is heavy and the FTI routes that import this file rarely render (Vercel CPU, Dec 2026).
        const { renderFTIPdf } = await import("@/lib/ftiPdf");
        const pdf = await renderFTIPdf(full, await getAllMiscellaneous(), signature);
        const fileId = full.ftiFileLink?.match(/^https:\/\/drive\.google\.com\/file\/d\/([\w-]+)\/view(?:\?.*)?$/)?.[1];
        if (full.ftiFileLink && !fileId) throw new Error("Unsupported FTI PDF link; cannot safely replace it.");
        const link = await savePdfFile(drive, { fileId, folderId, name: `FTI_${full.controlNo}.pdf`, pdf });
        await recordPdfResult(String(row[0]), index, ["", "", 0], link);
        completed++;
      } catch (error) {
        if (isUncertainFTIWrite(error)) throw error;
        const attempts = (Number(row[13]) || 0) + 1;
        const retryAt = new Date(Date.now() + Math.min(60, 2 ** Math.min(attempts, 6)) * 60_000).toISOString();
        await recordPdfResult(String(row[0]), index, ["FAILED", retryAt, attempts]);
        failed++;
      } finally { invalidateFTICache(); }
      return true;
    });
    if (!processed) break;
  }
  return { completed, failedThisRun: failed, ...await getFTIPdfJobSummary() };
}
