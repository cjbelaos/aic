/**
 * Quotation writes on PostgreSQL. Takes the same row arrays the Sheets path builds, so
 * both backends store the same values. Callers hold the quotation lock.
 */
import { currentActor, inTransaction, txQuery } from "@/lib/db/postgres";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { SHEET_COLUMNS } from "@/lib/db/sheetColumns.generated";

type Row = readonly unknown[];
export type QuotationRows = { header: Row; details: Row[]; notations: Row[] };

// Column name and its position in the Sheets row.
const DETAILS = { table: "aic.quotation_details", columns: [["quotation_no", 0], ["product_id", 1], ["product_code_snapshot", 2], ["description_snapshot", 3], ["quantity", 4], ["unit_snapshot", 5], ["unit_price_snapshot", 6], ["customer_id", 7], ["line_metadata", 12]] } as const;
const NOTATIONS = { table: "aic.quotation_notations", columns: [["quotation_no", 0], ["notation", 1]] } as const;

const value = (cell: unknown) => (cell === undefined || cell === null || String(cell).trim() === "" ? null : cell);

const lineIds = async (table: string, quotationNo: string) =>
  (await txQuery<{ id: string }>(`select id from ${table} where quotation_no = $1 order by source_row nulls last, created_at nulls last, id`, [quotationNo])).map((row) => row.id);

/** Updates lines in place (keeping who created them), appends extras, deletes the surplus. */
async function replaceLines({ table, columns }: typeof DETAILS | typeof NOTATIONS, ids: string[], rows: Row[]): Promise<void> {
  const names = columns.map(([name]) => name);
  for (const [i, row] of rows.entries()) {
    const values = columns.map(([, index]) => value(row[index]));
    if (i < ids.length) {
      await txQuery(`update ${table} set ${names.map((name, n) => `${name} = $${n + 2}`).join(", ")} where id = $1`, [ids[i], ...values]);
    } else {
      await txQuery(
        `insert into ${table} (line_no, ${names.join(", ")}) values ((select coalesce(max(line_no), 0) + 1 from ${table}), ${names.map((_, n) => `$${n + 1}`).join(", ")})`,
        values,
      );
    }
  }
  const surplus = ids.slice(rows.length);
  if (surplus.length) await txQuery(`delete from ${table} where id = any($1::bigint[])`, [surplus]);
}

const writeHeader = (header: Row) => upsertSheetRows("Quotations", SHEET_COLUMNS.Quotations.headers, [header]);

export async function createQuotationPg(actor: string, rows: QuotationRows): Promise<void> {
  await inTransaction(actor, async () => {
    await writeHeader(rows.header);
    await replaceLines(DETAILS, [], rows.details);
    await replaceLines(NOTATIONS, [], rows.notations);
  });
}

/** `quotationNo` is the stored number; a draft being numbered changes it. */
export async function updateQuotationPg(actor: string, quotationNo: string, rows: QuotationRows): Promise<void> {
  await inTransaction(actor, async () => {
    const detailIds = await lineIds(DETAILS.table, quotationNo);
    const notationIds = await lineIds(NOTATIONS.table, quotationNo);
    const next = String(rows.header[0]);
    if (next !== quotationNo) {
      // The lines reference the number without cascade: detach, renumber, and replaceLines re-attaches them.
      for (const table of [DETAILS.table, NOTATIONS.table]) await txQuery(`update ${table} set quotation_no = null where quotation_no = $1`, [quotationNo]);
      await txQuery("update aic.quotations set quotation_no = $2 where quotation_no = $1", [quotationNo, next]);
    }
    await writeHeader(rows.header);
    await replaceLines(DETAILS, detailIds, rows.details);
    await replaceLines(NOTATIONS, notationIds, rows.notations);
  });
}

export async function setQuotationStatusPg(actor: string, quotationNo: string, status: string): Promise<void> {
  await inTransaction(actor, () => txQuery("update aic.quotations set status = $2 where quotation_no = $1", [quotationNo, status]));
}

/** A database trigger keeps the edit stamp when only the PDF link changes. */
export async function setQuotationFilePg(actor: string, quotationNo: string, link: string): Promise<void> {
  await inTransaction(actor, () => txQuery("update aic.quotations set file_link = $2 where quotation_no = $1", [quotationNo, link]));
}

export async function deleteQuotationPg(actor: string, quotationNo: string): Promise<void> {
  await inTransaction(actor, async () => {
    // Only FAILED send attempts can remain here; keep them, detached, as the Sheets path does.
    await txQuery("update aic.quotation_history set quotation_no = null where quotation_no = $1", [quotationNo]);
    for (const table of [DETAILS.table, NOTATIONS.table, "aic.quotations"]) await txQuery(`delete from ${table} where quotation_no = $1`, [quotationNo]);
  });
}

export async function saveQuotationHistoryPg(actor: string, headers: readonly string[], row: Row): Promise<void> {
  await inTransaction(currentActor() ?? actor, () => upsertSheetRows("QuotationHistory", headers, [row]));
}

/** Records the delivered email and advances the quotation to that revision, together. */
export async function completeQuotationSendPg(
  entry: { quotationNo: string; file: string; sentBy: string; sentAt: string; revision: number },
  headers: readonly string[], row: Row,
): Promise<void> {
  await inTransaction(currentActor() ?? entry.sentBy, async () => {
    await upsertSheetRows("QuotationHistory", headers, [row]);
    await txQuery(
      "update aic.quotations set file_link = $2, sent_by = $3, status = 'SENT', revision = $4, revision_pending = false, last_sent_at = $5 where quotation_no = $1",
      [entry.quotationNo, entry.file, entry.sentBy, entry.revision, entry.sentAt],
    );
  });
}
