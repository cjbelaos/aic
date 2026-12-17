import { NextResponse } from "next/server";
import { isPmsCycleStart } from "@/lib/contractBillingPeriod";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { getContracts, addContract } from "@/lib/contractSheets";
import { getCustomers } from "@/lib/companySheets";
import { CreateContractPayload } from "@/types/contract";
import { ContractNoteError, validateContractNoteText } from "@/lib/contractNoteSheets";
import { withSharedReads } from "@/lib/googleSheets";

/**
 * GET /api/contracts
 * Fetches contract header entries.
 * Optional query parameter: ?companyId=COMP-0001
 */
// Reads over the Google Sheets limit wait and retry.
export const maxDuration = 60;

export async function GET(request: Request) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  try {
    const { searchParams } = new URL(request.url);
    const companyId = searchParams.get("companyId");

    let contracts = await withSharedReads(() => getContracts());

    if (companyId) {
      contracts = contracts.filter(
        (c) => c.companyId?.trim() === companyId.trim(),
      );
    }

    return NextResponse.json(contracts, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch contracts.";
    return NextResponse.json({ error: message }, { status: error instanceof Error && error.name === "ContractConflictError" ? 409 : 500 });
  }
}

/**
 * POST /api/contracts
 * Creates a new contract header entry.
 */
export async function POST(request: Request) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  try {
    const body: CreateContractPayload = await request.json();
    if (body.notes !== undefined && body.notes !== "") validateContractNoteText(body.notes);

    if (!body.companyId?.trim()) {
      return NextResponse.json(
        { error: "Company ID is required." },
        { status: 400 },
      );
    }
    if (!body.agreementType?.trim()) {
      return NextResponse.json(
        { error: "Agreement type is required." },
        { status: 400 },
      );
    }
    if (!body.startDate?.trim()) {
      return NextResponse.json(
        { error: "Start date is required." },
        { status: 400 },
      );
    }
    if (body.agreementType !== undefined && !["Contract", "PO", "Continuous"].includes(body.agreementType)) {
      return NextResponse.json({ error: "Agreement type must be Contract, PO, or Continuous." }, { status: 400 });
    }
    // Continuous agreements run until cancelled: no end date.
    if (body.agreementType === "Continuous") body.endDate = "";
    else if (!body.endDate?.trim()) {
      return NextResponse.json(
        { error: "End date is required." },
        { status: 400 },
      );
    }

    if (body.paperworkStatus !== undefined && !["Pending", "Complete"].includes(body.paperworkStatus)) {
      return NextResponse.json({ error: "Paperwork status must be Pending or Complete." }, { status: 400 });
    }
    if (body.notarizedHardcopyStatus !== undefined && !["Unknown", "Yes", "No"].includes(body.notarizedHardcopyStatus)) {
      return NextResponse.json({ error: "Notarized hardcopy must be Unknown, Yes, or No." }, { status: 400 });
    }

    if (body.serviceFeeFrequency !== undefined && body.serviceFeeFrequency !== "Monthly" && body.serviceFeeFrequency !== "Quarterly") {
      return NextResponse.json({ error: "PMS service frequency must be Monthly or Quarterly." }, { status: 400 });
    }
    if (body.pmsCycleStart !== undefined && body.pmsCycleStart !== "" && !isPmsCycleStart(body.pmsCycleStart)) {
      return NextResponse.json({ error: "PMS cycle start must be a month (YYYY-MM)." }, { status: 400 });
    }

    // Validate customer existence by Company ID
    const customers = await getCustomers();
    const customerExists = customers.some(
      (c) => c.companyId?.trim() === body.companyId.trim(),
    );
    if (!customerExists) {
      return NextResponse.json(
        { error: `Company with ID "${body.companyId}" not found.` },
        { status: 400 },
      );
    }

    const created = await addContract(body);
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to create contract.";
    return NextResponse.json({ error: message }, { status: error instanceof ContractNoteError ? error.status : error instanceof Error && error.name === "ContractConflictError" ? 409 : 500 });
  }
}
