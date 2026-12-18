import { NextResponse } from "next/server";
import { notifyRecommender } from "@/lib/salesOrders/recommenderNotice";
import { shouldSendRecommenderNotice } from "@/lib/recommendedBy";
import { resolveOrderRecommender } from "@/lib/salesOrders/recommender";
import { requireSalesPermission, salesErrorResponse, toActor } from "@/lib/salesOrders/http-helpers";
import { attachDocument, createOrder, listOrders } from "@/lib/salesOrders/service";
import { syncSalesOrderToTracker } from "@/lib/salesOrders/trackerWriter";
import { parseCreateOrderInput } from "@/lib/salesOrders/validation";
import { getQuotationByRefNo } from "@/lib/quotationSheets";
import { getProducts } from "@/lib/productSheets";
import { getProductCategories, getProductUnits } from "@/lib/productReferenceSheets";
import { bindNewCatalogLines } from "@/lib/salesOrders/catalogBinding";
import { withSharedReads } from "@/lib/googleSheets";

// Reads over the Google Sheets limit wait and retry.
export const maxDuration = 60;

export async function GET(request: Request) {
  const auth = await requireSalesPermission("so.view");
  if (auth.response) return auth.response;
  try {
    const url = new URL(request.url);
    const query = url.searchParams;
    const result = await withSharedReads(() => listOrders({
      page: Number.parseInt(query.get("page") ?? "1"),
      pageSize: Number.parseInt(query.get("pageSize") ?? "15"),
      q: query.get("q") ?? undefined,
      status: query.get("status") ?? undefined,
      fulfillmentStatus: query.get("fulfillmentStatus") ?? undefined,
      customerId: query.get("customerId") ?? undefined,
      category: query.get("category") ?? undefined,
      assignedToUserId: query.get("assignedToUserId") ?? undefined,
      dateFrom: query.get("dateFrom") ?? undefined,
      dateTo: query.get("dateTo") ?? undefined,
      overdue: query.get("overdue") === "true",
      view: (query.get("view") === "services" ? "services" : "all"),
    }));
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return salesErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const auth = await requireSalesPermission("so.create");
  if (auth.response) return auth.response;
  try {
    const body = await request.json();
    const input = parseCreateOrderInput(body);
    const needsCatalog = input.lines.some((line) => line.lineType === "SERVICE" || !!line.productId);
    const catalog = needsCatalog ? await Promise.all([getProducts(), getProductCategories(), getProductUnits()]) : null;
    const lines = catalog ? bindNewCatalogLines(input.lines, { products: catalog[0], categories: catalog[1], units: catalog[2] }) : input.lines;
    const session = auth.session;
    let quotationUrl = "";
    let quotationFileId = "";
    let sourceQuotation: Awaited<ReturnType<typeof getQuotationByRefNo>> = null;
    if (input.quotationSource === "INTERNAL" && input.sourceQuotationNo) {
      const quotation = await getQuotationByRefNo(input.sourceQuotationNo);
      sourceQuotation = quotation;
      quotationUrl = quotation?.file ?? "";
      quotationFileId = quotationUrl.match(/\/d\/([a-zA-Z0-9_-]+)/)?.[1] ?? "";
      if (!quotationFileId) throw new Error(`Quotation ${input.sourceQuotationNo} has no saved PDF. Save its PDF before creating a Sales Order.`);
    }
    const recommender = await resolveOrderRecommender(input.recommendedByUserId, sourceQuotation ? { recommendedByUserId: sourceQuotation?.recommendedByUserId ?? "", recommendedByName: sourceQuotation?.recommendedByName ?? "" } : undefined);
    const detail = await createOrder(toActor(session), {
      ...recommender,
      commandId: input.commandId,
      billingType: input.billingType,
      discountSettings: input.discountSettings,
      initialStatus: input.initialStatus,
      sourceQuotationNo: input.sourceQuotationNo,
      quotationSource: input.quotationSource,
      externalQuotationNo: input.externalQuotationNo,
      customerId: input.customerId,
      customerNameSnapshot: input.customerNameSnapshot,
      customerTINSnapshot: input.customerTINSnapshot,
      billingAddressSnapshot: input.billingAddressSnapshot,
      contactId: input.contactId,
      contactNameSnapshot: input.contactNameSnapshot,
      contactPhoneSnapshot: input.contactPhoneSnapshot,
      deliveryAddressSnapshot: input.deliveryAddressSnapshot,
      customerPONo: input.customerPONo,
      paymentTermId: input.paymentTermId,
      paymentTermsSnapshot: input.paymentTermsSnapshot,
      receivedDate: input.receivedDate,
      requiredDate: input.requiredDate,
      assignedToUserId: input.assignedToUserId,
      currency: input.currency,
      remarks: input.remarks,
      lines,
    });
    // Email first: a later tracker or document step failing must not lose it.
    const notice = shouldSendRecommenderNotice(null, detail.order.orderStatus)
      ? await notifyRecommender(detail.order, detail.items, new URL(request.url).origin)
      : undefined;
    if (quotationFileId) {
      await attachDocument(toActor(session), detail.order.salesOrderId, {
        commandId: crypto.randomUUID(), documentType: "QUOTATION",
        externalDocumentNo: input.sourceQuotationNo, driveFileId: quotationFileId,
        externalUrl: quotationUrl, fileName: `Quotation - ${input.sourceQuotationNo}.pdf`,
        mimeType: "application/pdf", orderVersion: detail.order.version,
      });
    }
    await syncSalesOrderToTracker(detail.order, detail.items, { quotation: quotationUrl });
    return NextResponse.json({ success: true, order: detail, notice }, { status: 201 });
  } catch (error) {
    return salesErrorResponse(error);
  }
}
