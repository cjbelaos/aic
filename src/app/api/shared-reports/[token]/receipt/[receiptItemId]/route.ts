import { NextResponse, type NextRequest } from "next/server";
import { loadReportInput } from "@/lib/expenseAnalytics/load";
import { driveFileId, SHARE_HEADERS, unavailable } from "@/lib/expenseAnalytics/sharing/http";
import { shareDeps } from "@/lib/expenseAnalytics/sharing/runtime";
import { resolveShare } from "@/lib/expenseAnalytics/sharing/service";
import { getDriveUploadClient } from "@/lib/googleSheets";

/** GET /api/shared-reports/<token>/receipt/<receiptItemId> — a receipt image, only when the link allows receipts. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ token: string; receiptItemId: string }> }) {
  const { token, receiptItemId } = await params;
  const result = await resolveShare(shareDeps(), token);
  if (!result.ok || !result.record.settings.receipts) return unavailable();
  // Only receipts inside the permitted report can be fetched; the real URL is looked up server-side.
  if (!result.model.receipts.some((r) => r.receiptItemId === receiptItemId)) return unavailable();
  const item = (await loadReportInput()).receipts.find((r) => r.receiptItemId === receiptItemId);
  const fileId = item ? driveFileId(item.receiptImageUrl || "") : null;
  if (!fileId) return unavailable();
  try {
    const drive = await getDriveUploadClient();
    const meta = await drive.files.get({ fileId, fields: "properties" });
    if (meta.data.properties?.purpose === "liquidation-return") return unavailable();
    const file = await drive.files.get({ fileId, alt: "media" }, { responseType: "arraybuffer" });
    // Only images and PDFs are served inline; anything else (html, svg, scripts) is refused, and nothing is sniffed.
    const type = String(file.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (!/^image\/(png|jpe?g|gif|webp|heic|heif|bmp)$/.test(type) && type !== "application/pdf") return unavailable();
    return new NextResponse(Buffer.from(file.data as ArrayBuffer), { headers: {
      ...SHARE_HEADERS, "Content-Type": type, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
    } });
  } catch {
    return unavailable();
  }
}
