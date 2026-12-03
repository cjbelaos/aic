import { currentActor, inTransaction, isPostgresBackend, txQuery } from "@/lib/db/postgres";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { nextStableId, parseSheetNumber } from "@/lib/sheets.utils";
import { nextReleaseNo, type StockRelease } from "@/lib/inventory/domain";
import { INVENTORY_SHEET_HEADERS, RELEASES_SHEET, client, guardWrite, readRows } from "@/lib/inventory/sheets";

// StockReleases A:O ReleaseId | ReleaseNo | Date | WarehouseId | TechnicianUserId | TechnicianName | Purpose | CompanyId | DrNumber | Note | Status | CreatedBy | CreatedAt | UpdatedBy | UpdatedAt
// Header rows only: a release's items are its StockMovements rows (sourceType RELEASE).

const text = (value: unknown) => String(value ?? "").trim();

function rowToRelease(row: unknown[]): StockRelease {
  return {
    releaseId: text(row[0]),
    releaseNo: text(row[1]),
    date: text(row[2]),
    warehouseId: text(row[3]),
    technicianUserId: text(row[4]),
    technicianName: text(row[5]),
    purpose: text(row[6]),
    companyId: text(row[7]),
    drNumber: text(row[8]) ? parseSheetNumber(row[8]) : null,
    note: text(row[9]),
    status: text(row[10]).toLowerCase() === "cancelled" ? "cancelled" : "released",
    createdBy: text(row[11]),
    createdAt: text(row[12]),
  };
}

export async function listReleases(): Promise<StockRelease[]> {
  return (await readRows(`${RELEASES_SHEET}!A2:O`)).map(rowToRelease).filter((r) => r.releaseId);
}

export async function appendRelease(input: Omit<StockRelease, "releaseId" | "releaseNo">, actor: string): Promise<StockRelease> {
  if (isPostgresBackend()) {
    return inTransaction(currentActor() ?? actor, async () => {
      // The number is read and written under one lock, so two saves cannot take it.
      await txQuery("select pg_advisory_xact_lock(hashtext('aic:inventory'))");
      const release = await numberRelease(input);
      await upsertSheetRows(RELEASES_SHEET, INVENTORY_SHEET_HEADERS[RELEASES_SHEET], [releaseToRow(release, actor)]);
      return release;
    });
  }
  const release = await numberRelease(input);
  const { sheets, spreadsheetId } = await client();
  await guardWrite(() => sheets.spreadsheets.values.append({ spreadsheetId, range: `${RELEASES_SHEET}!A:O`, valueInputOption: "RAW", insertDataOption: "INSERT_ROWS", requestBody: { values: [releaseToRow(release, actor)] } }));
  return release;
}

async function numberRelease(input: Omit<StockRelease, "releaseId" | "releaseNo">): Promise<StockRelease> {
  const existing = await listReleases();
  return {
    ...input,
    releaseId: nextStableId("RLS", existing.map((r) => r.releaseId)),
    releaseNo: nextReleaseNo(existing.map((r) => r.releaseNo), input.date),
  };
}

function releaseToRow(release: StockRelease, actor: string): Array<string | number> {
  return [release.releaseId, release.releaseNo, release.date, release.warehouseId, release.technicianUserId, release.technicianName, release.purpose, release.companyId, release.drNumber ?? "", release.note, release.status, release.createdBy, release.createdAt, actor, release.createdAt];
}

export async function setReleaseStatus(releaseId: string, status: StockRelease["status"], actor: string): Promise<void> {
  if (isPostgresBackend()) {
    await inTransaction(currentActor() ?? actor, async () => {
      const changed = await txQuery("update aic.stock_releases set status = $2 where release_id = $1 returning release_id", [releaseId, status]);
      if (!changed.length) throw new Error(`Stock release "${releaseId}" was not found.`);
    });
    return;
  }
  const rows = await readRows(`${RELEASES_SHEET}!A2:A`);
  const index = rows.findIndex((r) => text(r[0]) === releaseId);
  if (index < 0) throw new Error(`Stock release "${releaseId}" was not found.`);
  const { sheets, spreadsheetId } = await client();
  await guardWrite(() => sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: "RAW",
      data: [
        { range: `${RELEASES_SHEET}!K${index + 2}`, values: [[status]] },
        { range: `${RELEASES_SHEET}!N${index + 2}:O${index + 2}`, values: [[actor, new Date().toISOString()]] },
      ],
    },
  }));
}
