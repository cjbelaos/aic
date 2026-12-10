import { NextRequest, NextResponse } from "next/server";
import { Readable } from "stream";
import {
  getDriveUploadClient,
  escapeDriveQueryValue,
  getSheetsClient,
  getDatabaseSpreadsheetId,
} from "@/lib/googleSheets";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { dbQuery, inTransaction, isPostgresBackend, txQuery } from "@/lib/db/postgres";
import { driveFileId, savePdfFile } from "@/lib/drivePdf";

const PO_PARENT_FOLDER_ID = "1-5k5r_any6YzR88q4rscLwY940-VdWDL";

async function savePdfPg(poNumber: string | number, pdfBase64: string, userId: string) {
  const key = String(poNumber).trim();
  const [order] = await dbQuery<{ drive_file_link: string | null }>("select drive_file_link from aic.purchase_orders where po_number = $1", [key]);
  if (!order) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  const fileName = `${key.toUpperCase()}.pdf`;
  const drive = await getDriveUploadClient();
  const fileLink = await savePdfFile(drive, { fileId: driveFileId(order.drive_file_link), folderId: PO_PARENT_FOLDER_ID, name: fileName, pdf: Buffer.from(pdfBase64, "base64") });
  await inTransaction(userId, () => txQuery("update aic.purchase_orders set drive_file_link = $2 where po_number = $1", [key, fileLink]));
  return NextResponse.json({ success: true, fileLink, fileName, message: `Purchase Order saved to Google Drive as ${fileName}` });
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireAuthenticatedSession();
    if (session instanceof Response) return session;

    const body = (await req.json()) as {
      poNumber: number | string;
      supplierName: string;
      date: string;
      pdfBase64: string;
    };

    if (!body.pdfBase64 || !body.pdfBase64.trim()) {
      return NextResponse.json(
        { error: "pdfBase64 is required." },
        { status: 400 },
      );
    }

    if (!body.poNumber || !body.supplierName) {
      return NextResponse.json(
        { error: "poNumber and supplierName are required." },
        { status: 400 },
      );
    }

    if (isPostgresBackend()) return await savePdfPg(body.poNumber, body.pdfBase64, session.userId);

    // Resolve the stored file link before uploading, so renamed documents keep their file ID.
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();
    const receiptRows = await sheets.spreadsheets.values.get({ spreadsheetId, range: "PurchaseOrders!A2:M" });
    const rowIndex = (receiptRows.data.values ?? []).findIndex(row => String(row[0]).trim() === String(body.poNumber).trim());
    if (rowIndex < 0) return NextResponse.json({ error: "Document not found." }, { status: 404 });
    const storedLink = String(receiptRows.data.values![rowIndex][12] ?? "");
    const storedFileId = storedLink.match(/\/d\/([a-zA-Z0-9_-]+)/)?.[1] ?? storedLink.match(/[?&]id=([a-zA-Z0-9_-]+)/)?.[1];

    // Use the complete normalized PO number.
    // Example: "AIC-PO-2026-0001.pdf".
    const normalizedPONumber = String(body.poNumber).trim().toUpperCase();
    const fileName = `${normalizedPONumber}.pdf`;

    // PDF is generated client-side from the HTML form layout, then sent here as base64.
    const pdfBuffer = Buffer.from(body.pdfBase64, "base64");
    const pdfStream = Readable.from(pdfBuffer);

    // Upload directly to the PO parent folder (no year/month subfolders).
    const drive = await getDriveUploadClient();
    const targetFolderId = PO_PARENT_FOLDER_ID;

    // Check if file with same name already exists in the target folder
    const existingRes = storedFileId ? { data: { files: [{ id: storedFileId }] } } : await drive.files.list({
      q: `'${targetFolderId}' in parents and name = '${escapeDriveQueryValue(fileName)}' and trashed = false`,
      fields: "files(id, name)",
    });

    let fileId: string;
    if (existingRes.data.files && existingRes.data.files.length > 0) {
      fileId = existingRes.data.files[0].id!;
      await drive.files.update({
        fileId,
        requestBody: { name: fileName },
        media: { mimeType: "application/pdf", body: pdfStream },
      });
    } else {
      const uploadRes = await drive.files.create({
        requestBody: { name: fileName, parents: [targetFolderId] },
        media: { mimeType: "application/pdf", body: pdfStream },
      });
      fileId = uploadRes.data.id!;
    }

    const fileLink = `https://drive.google.com/file/d/${fileId}/view`;

    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `PurchaseOrders!M${rowIndex + 2}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[fileLink]] },
    });

    return NextResponse.json({
      success: true,
      fileId,
      fileLink,
      fileName,
      message: `Purchase Order saved to Google Drive as ${fileName}`,
    });
  } catch (error) {
    console.error("Save PO PDF to Drive error:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to save PO PDF to Google Drive",
      },
      { status: 500 },
    );
  }
}
