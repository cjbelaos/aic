import { NextResponse } from "next/server";
import {
  getQuotationByRefNo,
  deleteQuotationByRefNo,
  updateQuotation,
} from "@/lib/quotationSheets";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { CreateQuotationPayload } from "@/types/quotation";
import { QuotationError } from "@/lib/quotationTerms";
import { resolveQuotationRecommender } from "@/lib/quotationRecommender";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ refNo: string }> },
) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  try {
    const { refNo } = await params;
    const quotation = await getQuotationByRefNo(refNo);
    if (!quotation) {
      return NextResponse.json(
        { error: "Quotation not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(quotation, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch quotation.";
    return NextResponse.json({ error: message }, { status: error instanceof QuotationError ? error.status : 500 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ refNo: string }> },
) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  try {
    const { refNo } = await params;
    await deleteQuotationByRefNo(refNo, session.username);
    return NextResponse.json(
      { success: true, message: "Quotation deleted successfully." },
      { status: 200 },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to delete quotation.";
    return NextResponse.json({ error: message }, { status: error instanceof QuotationError ? error.status : 500 });
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ refNo: string }> },
) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  try {
    const { refNo } = await params;
    const body: CreateQuotationPayload = await request.json();
    if (body.shippingFee !== undefined && (typeof body.shippingFee !== "number" || !Number.isFinite(body.shippingFee) || body.shippingFee < 0)) {
      return NextResponse.json({ error: "Shipping fee must be a non-negative number." }, { status: 400 });
    }
    if (body.singleTotalPrice !== undefined && (typeof body.singleTotalPrice !== "number" || !Number.isFinite(body.singleTotalPrice) || body.singleTotalPrice < 0)) {
      return NextResponse.json({ error: "The combined total price must be a non-negative number." }, { status: 400 });
    }
    if (body.pricingMode !== undefined && body.pricingMode !== "PER_LINE" && body.pricingMode !== "SINGLE_TOTAL") {
      return NextResponse.json({ error: "Pricing mode must be PER_LINE or SINGLE_TOTAL." }, { status: 400 });
    }
    const current = await getQuotationByRefNo(refNo);
    const recommender = await resolveQuotationRecommender(body.recommendedByUserId, { recommendedByUserId: current?.recommendedByUserId ?? "", recommendedByName: current?.recommendedByName ?? "" });
    const updated = await updateQuotation(refNo, { ...body, ...recommender }, session.username);
    return NextResponse.json(updated, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to update quotation.";
    return NextResponse.json({ error: message }, { status: error instanceof QuotationError ? error.status : 500 });
  }
}
