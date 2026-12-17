import { InvoiceBillingError } from "@/lib/serviceInvoiceBilling";
import { resolveInvoiceDiscount, hydrateInvoiceDiscount, invoiceDiscountSnapshot } from "@/lib/serviceInvoiceDiscounts";
import { parseInvoiceMetadata, paymentStatusFor } from "@/lib/serviceInvoiceTracking";
import { after, NextResponse } from "next/server";
import { syncServiceInvoiceToTracker } from "@/lib/serviceInvoiceTracker/sync";
import { requireAuthenticatedSession, isAdminUser, isViewOnlyUser } from "@/lib/auth/session";
import {
  updateServiceInvoice,
  updateServiceInvoiceCategory,
  updateServiceInvoicePayment,
  deleteServiceInvoice,
  resolvePreparedByPosition,
  UpdateServiceInvoicePayload,
  readServiceInvoiceItemValues,
} from "@/lib/serviceInvoiceSheets";
import { getSheetsClient, getDatabaseSpreadsheetId, withSharedReads } from "@/lib/googleSheets";
import { getCustomers } from "@/lib/companySheets";
import { billedPartyDetails } from "@/lib/deliveryPrintForm";
import { resolveDeliveryReceiptReferences } from "@/lib/deliverySheets";
import { getOrderDetail } from "@/lib/salesOrders/service";
import { getUserById } from "@/lib/userSheets";

const SERVICE_INVOICES_SHEET = "ServiceInvoices";

// Reads over the Google Sheets limit wait and retry.
export const maxDuration = 60;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ invoiceNo: string }> },
) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  try {
    const { invoiceNo } = await params;
    const normalized = decodeURIComponent(invoiceNo).trim();
    if (!normalized) {
      return NextResponse.json(
        { error: "Invalid invoice number." },
        { status: 400 },
      );
    }

    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    // 1. Find invoice header row
    const invRows = await withSharedReads(() => sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${SERVICE_INVOICES_SHEET}!A2:A`,
    }));
    const rows = invRows.data.values || [];
    const invRowIdx = rows.findIndex(
      (row) => String(row[0] ?? "").trim() === normalized,
    );
    if (invRowIdx < 0) {
      return NextResponse.json(
        { error: `Invoice "${normalized}" not found.` },
        { status: 404 },
      );
    }
    const invRowNumber = invRowIdx + 2;

    const invResponse = await withSharedReads(() => sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${SERVICE_INVOICES_SHEET}!A${invRowNumber}:Z${invRowNumber}`,
    }));
    const invRow = invResponse.data.values?.[0] || [];
    const date = String(invRow[1] ?? "").trim();
    const customerId = String(invRow[2] ?? "").trim();
    const storedPreparedBy = String(invRow[3] ?? "").trim();
    const createdBy = String(invRow[4] ?? "").trim();
    const preparedBy = createdBy
      ? (await withSharedReads(() => getUserById(createdBy)))?.fullName?.trim() || storedPreparedBy
      : storedPreparedBy;
    const preparedByPosition = await withSharedReads(() => resolvePreparedByPosition(createdBy));
    const linkedDrNumber = parseInt(String(invRow[11] ?? ""), 10);
    const directSalesOrderId = String(invRow[18] ?? "").trim();
    const references = Number.isFinite(linkedDrNumber)
      ? await resolveDeliveryReceiptReferences(linkedDrNumber, { persist: !isViewOnlyUser(session) })
      : directSalesOrderId && invRow[20] !== "TR_NUMBER"
        ? await withSharedReads(() => getOrderDetail(directSalesOrderId)).then((detail) => ({ poNo: detail.order.customerPONo || "", trNo: detail.order.salesOrderNo || "" }))
        : { poNo: String(invRow[16] ?? "").trim(), trNo: String(invRow[17] ?? "").trim() };

    // 2. Fetch items
    const allItemRows = await withSharedReads(() => readServiceInvoiceItemValues(sheets, spreadsheetId));
    const items = allItemRows
      .filter(
        (row) => String(row[0] ?? "").trim() === normalized,
      )
      .map((row) => ({
        productId: String(row[5] ?? "").trim() || undefined,
        productCategoryId: String(row[6] ?? "").trim() || undefined,
        description: String(row[1] ?? "").trim(),
        quantity: parseFloat(String(row[2] ?? "0")) || 0,
        unitPrice: parseFloat(String(row[3] ?? "0")) || 0,
        amount: parseFloat(String(row[4] ?? "0")) || 0,
      }));

    // 3. Fetch customer details
    const customers = await withSharedReads(() => getCustomers());
    const company = customers.find(
      (c) => c.companyId === customerId || c.id === customerId,
    );
    const companyName = company?.companyName || customerId;
    const metadata = parseInvoiceMetadata(invRow[19]);
    const { address, tin } = billedPartyDetails(company, customers, metadata.serviceContext);
    const sourceId = ("salesOrderId" in references ? references.salesOrderId : undefined) || directSalesOrderId;
    let discountData = invoiceDiscountSnapshot(metadata.discountData);
    hydrateInvoiceDiscount(items, discountData);
    if (["draft", "created"].includes(String(invRow[8])) && sourceId) {
      const source = await withSharedReads(() => getOrderDetail(String(sourceId)));
      if (discountData?.sourceVersion !== source.order.version) discountData = resolveInvoiceDiscount(items, undefined, source);
      hydrateInvoiceDiscount(items, discountData);
    }

    return NextResponse.json(
      {
        success: true,
        invoiceKind: "service",
        invoiceNo: normalized,
        companyName,
        address,
        tin,
        date,
        preparedBy,
        preparedByPosition,
        serviceContext: metadata.serviceContext,
        items,
        discountSettings: discountData?.discountSettings,
        discountAmount: discountData?.discountAmount,
        withholdingApplied: metadata.withholdingApplied as boolean | undefined,
        status: invRow[8] === "paid" ? "created" : String(invRow[8] ?? "created").trim(),
        paymentStatus: paymentStatusFor(String(invRow[8]), metadata),
        scannedFileLink: metadata.scannedFileLink,
        scannedStatus: metadata.scannedFileLink ? "scanned" : "not_scanned",
        statusReason: metadata.statusReason,
        driveFileLink: String(invRow[9] ?? "").trim() || undefined,
        drNumber: Number.isFinite(linkedDrNumber) ? linkedDrNumber : undefined,
        poNo: references.poNo || undefined,
        trNo: references.trNo || undefined,
        salesOrderId: directSalesOrderId || undefined,
        referenceMode: invRow[20] === "TR_NUMBER" ? "TR_NUMBER" : "SALES_ORDER",
        replacesInvoiceNo: (() => { try { return JSON.parse(String(invRow[19] ?? "{}")).replacesInvoiceNo; } catch { return undefined; } })(),
        replacementInvoiceNo: (() => { try { return JSON.parse(String(invRow[19] ?? "{}")).replacementInvoiceNo; } catch { return undefined; } })(),
        assignedTechnicianUserId: String(invRow[12] ?? "").trim() || undefined,
        assignedTechnicianName: String(invRow[13] ?? "").trim() || undefined,
        serviceReportId: String(invRow[14] ?? "").trim() || undefined,
        serviceReportStatus: String(invRow[15] ?? "").trim() || undefined,
        manualCompletionStatus: metadata.status,
        manualCompletionDate: metadata.completionDate,
        manualCompletionTechnicianId: metadata.technicianId,
        manualCompletionTechnicianName: metadata.technicianName,
        manualCompletionNotes: metadata.notes,

      },
      { status: 200 },
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to fetch service invoice preview.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ invoiceNo: string }> }) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  try {
    const { invoiceNo } = await params;
    const body = await request.json();
    if (body.paymentStatus !== undefined) {
      if (!isAdminUser(session)) return NextResponse.json({ error: "Admin access required." }, { status: 403 });
      if (body.manualCategories !== undefined) return NextResponse.json({ error: "Update payment and category separately." }, { status: 400 });
      await updateServiceInvoicePayment(decodeURIComponent(invoiceNo).trim(), body.paymentStatus, session.userId);
    } else await updateServiceInvoiceCategory(decodeURIComponent(invoiceNo).trim(), body.manualCategories, session.userId);
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to update invoice category.";
    const status = /not found/i.test(message) ? 404 : /Invalid invoice category|Invalid payment status|active invoices|automatically assigned|no longer be edited/i.test(message) ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ invoiceNo: string }> },
) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  try {
    const { invoiceNo } = await params;
    const normalized = decodeURIComponent(invoiceNo).trim();

    const body: UpdateServiceInvoicePayload = await request.json();
    if ("paymentStatus" in body) return NextResponse.json({ error: "Use the admin payment update action." }, { status: 400 });
    const result = await updateServiceInvoice(normalized, body, session.userId);
    after(() => syncServiceInvoiceToTracker(result.invoiceNo || normalized));
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to update service invoice.";
    const isValidationError = error instanceof InvoiceBillingError || /Assigned Technician|Delivery Receipt|Sales Order|different customer|Invalid invoice category|Invalid invoice status|reason is required|Resolve recorded payments|no longer be edited/i.test(message);
    return NextResponse.json({ error: message }, { status: isValidationError ? 400 : 500 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ invoiceNo: string }> },
) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  try {
    const { invoiceNo } = await params;
    const normalized = decodeURIComponent(invoiceNo).trim();
    await deleteServiceInvoice(normalized);
    after(() => syncServiceInvoiceToTracker(normalized));
    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to delete service invoice.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
