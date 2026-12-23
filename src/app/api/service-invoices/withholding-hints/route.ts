import { NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { getSheetsClient, withSharedReads } from "@/lib/googleSheets";
import { resolveTrackerTarget } from "@/lib/serviceInvoiceTracker/sheet";
import { withholdingHints } from "@/lib/serviceInvoiceTracker/withholding";

// Reads over the Google Sheets limit wait and retry.
export const maxDuration = 60;

/** Which customers withhold tax, from the payments on the accounting tracker. Read-only. */
export async function GET() {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  try {
    const { spreadsheetId, sheetId } = resolveTrackerTarget();
    const rows = await withSharedReads(async () => {
      const sheets = await getSheetsClient();
      const metadata = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(sheetId,title)" });
      const title = metadata.data.sheets?.find(sheet => sheet.properties?.sheetId === sheetId)?.properties?.title;
      if (!title) throw new Error("Service Invoice tracker tab was not found.");
      const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: `'${title.replace(/'/g, "''")}'!A1:Q`, valueRenderOption: "UNFORMATTED_VALUE" });
      return (response.data.values ?? []) as unknown[][];
    });
    return NextResponse.json(withholdingHints(rows), { status: 200 });
  } catch (error) {
    console.error("Failed to read withholding history from the tracker:", error);
    return NextResponse.json({ error: "Could not read the payment history." }, { status: 500 });
  }
}
