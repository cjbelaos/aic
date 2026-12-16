import { NextRequest, NextResponse } from "next/server";
import { Readable } from "stream";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { canUploadScans, SCAN_UPLOAD_FORBIDDEN_MESSAGE } from "@/lib/scanUploadAccess";
import { getDriveUploadClient, findOrCreateDriveFolder } from "@/lib/googleSheets";
import { trashReplacedScan, trashLeftoverScans, DELIVERY_RECEIPT_SCAN_KEY, noDateWarning, scanCustomerName } from "@/lib/scannedCopyDrive";
import { scanExtension, scannedCopyFileName } from "@/lib/scannedCopyFileName";
import { trackerWarningAfterScan } from "@/lib/documentHandoverSheets";
import {
  completeDeliveryReceiptFromScan,
  ensureDeliveryReceiptScanColumns,
  findDeliveryReceiptForScan,
  recordDeliveryReceiptScan,
} from "@/lib/deliverySheets";

/** Scanned DR "DELIVERY RECEIPT" folder; scans are filed in a subfolder per year of the DR's delivery date. */
const DR_SCAN_DRIVE_FOLDER_ID = "1sya8h4vz1kuvCtuhcvO7PCoB0jZ0vxlB";
const ALLOWED_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

/**
 * POST /api/deliveries/upload-scanned
 * Uploads a signed, scanned Delivery Receipt to Drive, stores its link on the DR
 * (columns AB:AD), completes an issued DR, and returns its Document Tracker entry.
 *
 * Body: multipart/form-data with `file` and `drNumber`.
 * Returns: { success, fileLink, fileName, fileId, trackerWarning?, statusWarning? }
 */
export async function POST(req: NextRequest) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  if (!(await canUploadScans(session))) {
    return NextResponse.json({ error: SCAN_UPLOAD_FORBIDDEN_MESSAGE }, { status: 403 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid multipart form data." }, { status: 400 });
  }

  const file = formData.get("file");
  const drNumberText = (formData.get("drNumber") || "").toString().trim();
  const drNumber = Number.parseInt(drNumberText, 10);
  if (!/^\d+$/.test(drNumberText) || drNumber <= 0) {
    return NextResponse.json({ error: "A valid drNumber is required." }, { status: 400 });
  }
  if (!file || typeof file === "string") {
    return NextResponse.json({ error: "Missing file field in upload." }, { status: 400 });
  }
  if (!ALLOWED_TYPES.includes(file.type)) {
    return NextResponse.json({ error: "Upload a PDF, JPEG, PNG or WebP scan." }, { status: 400 });
  }
  if (file.size > 10 * 1024 * 1024) {
    return NextResponse.json({ error: "File must be 10 MB or smaller." }, { status: 400 });
  }

  try {
    const receipt = await findDeliveryReceiptForScan(drNumber);
    if (!receipt) {
      return NextResponse.json({ error: `DR ${drNumber} not found.` }, { status: 404 });
    }
    const expectedScan = formData.get("expectedScan");
    if (typeof expectedScan === "string" && expectedScan !== (receipt.scannedFileLink || "")) {
      return NextResponse.json({ error: "The signed scan changed. Refresh the register and review the current copy before uploading." }, { status: 409 });
    }

    // Before anything is uploaded: a sheet that can't hold the link must not leave a Drive file behind.
    await ensureDeliveryReceiptScanColumns();

    const year = /^\d{4}/.exec(receipt.date)?.[0] ?? String(new Date().getFullYear());
    const drive = await getDriveUploadClient();
    const yearFolderId = await findOrCreateDriveFolder(drive, year, DR_SCAN_DRIVE_FOLDER_ID);

    const customerName = await scanCustomerName(receipt.companyId);
    const { name: fileName, usedToday } = scannedCopyFileName({
      prefix: "DR",
      date: receipt.date,
      number: String(drNumber),
      customer: customerName,
      extension: scanExtension(file.name, file.type),
    });
    const uploaded = await drive.files.create({
      requestBody: { name: fileName, parents: [yearFolderId], mimeType: file.type, appProperties: { [DELIVERY_RECEIPT_SCAN_KEY]: String(drNumber) } },
      media: { mimeType: file.type, body: Readable.from(Buffer.from(await file.arrayBuffer())) },
      fields: "id, createdTime",
      supportsAllDrives: true,
    });
    const fileId = uploaded.data.id || "";
    const fileLink = `https://drive.google.com/file/d/${fileId}/view`;

    try {
      await drive.permissions.create({ fileId, requestBody: { role: "reader", type: "anyone" }, supportsAllDrives: true });
    } catch (permError) {
      console.warn("Could not set public read permission on scanned DR file:", permError);
    }

    await recordDeliveryReceiptScan(receipt.rowNumber, fileLink, session.userId);

    // A signed copy is back: complete the DR and return it in the Document Tracker.
    // None of the follow-up steps undoes the saved scan.
    const warnings: string[] = [];
    if (usedToday) warnings.push(noDateWarning("DR"));
    const replaceWarning = await trashReplacedScan(drive, receipt.scannedFileLink);
    if (replaceWarning) warnings.push(replaceWarning);
    // An upload that stored its file but failed to save it left no link to replace.
    const leftoverWarning = await trashLeftoverScans(drive, DELIVERY_RECEIPT_SCAN_KEY, String(drNumber), { id: fileId, createdTime: uploaded.data.createdTime ?? "" });
    if (leftoverWarning) warnings.push(leftoverWarning);
    try {
      await completeDeliveryReceiptFromScan(drNumber, receipt.rowNumber, receipt.status, session.userId);
    } catch (error) {
      console.error("Scanned DR saved but its status could not be completed:", error);
      warnings.push(`Scan saved, but the DR was not marked completed: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    const statusWarning = warnings.join(" ") || undefined;
    const trackerWarning = await trackerWarningAfterScan({
      documentType: "delivery_receipt",
      documentNumber: String(drNumber),
      actor: session,
      resolveCustomerName: async () => customerName,
    });

    return NextResponse.json({ success: true, fileId, fileLink, fileName, trackerWarning, statusWarning });
  } catch (error) {
    console.error("Scanned DR upload error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to upload scanned DR." },
      { status: 500 },
    );
  }
}
