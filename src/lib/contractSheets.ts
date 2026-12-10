import { getSheetsClient, getDatabaseSpreadsheetId } from "@/lib/googleSheets";
import { isPostgresBackend, txQuery } from "@/lib/db/postgres";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { SHEET_COLUMNS } from "@/lib/db/sheetColumns.generated";
import { writeMasterData } from "@/lib/masterDataTransaction";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import {
  Contract,
  CreateContractPayload,
  UpdateContractPayload,
  AgreementType,
  ContractStatus,
} from "@/types/contract";
import { ContractConflictError, contractDeleteBlocker, duplicateContractIds, nextContractId } from "@/lib/contractIntegrity";
import type { sheets_v4 } from "googleapis";
import { serviceFrequencyForItems } from "./contractServiceFrequency";
import { toPmsCycleStart } from "./contractBillingPeriod";
import { appendContractWithInitialNote, insertContractNotePg, getContractNotes, ContractNoteError, CONTRACT_NOTES_TAB } from "./contractNoteSheets";
import { sortContractNotes } from "./contractNotes";
import { getCompanies } from "./companySheets";
import { validateForCompany } from "./deliveryPrintForm";

/** Throws when a contract's FOR client is not a company billed to its customer. */
async function assertContractForCompany(companyId: string, forCompanyId: string | undefined): Promise<void> {
  if (!forCompanyId) return;
  const error = validateForCompany(await getCompanies(), companyId, forCompanyId);
  if (error) throw new Error(error.replace("this DR's company", "this contract's customer"));
}

const CONTRACTS_SHEET = "Contracts";
const CONTRACTS_RANGE = `${CONTRACTS_SHEET}!A2:Q`;
// Columns: A:I contract header, J: Notes, K: SoftCopyDriveLink, L: ScannedSignedCopyDriveLink, M: ServiceFeeFrequency, N: PaperworkStatus, O: NotarizedHardcopyStatus, P: PmsCycleStart (YYYY-MM)

/**
 * GET: Fetches all contract header rows from Google Sheets.
 */
export async function getContracts(): Promise<Contract[]> {
  try {
    const rows = isPostgresBackend()
      ? await sheetRowsForRange(CONTRACTS_RANGE)
      : (await (await getSheetsClient()).spreadsheets.values.get({ spreadsheetId: await getDatabaseSpreadsheetId(), range: CONTRACTS_RANGE })).data.values;
    if (!rows || rows.length === 0) return [];

    const itemValues = isPostgresBackend()
      ? await sheetRowsForRange("ContractItems!A2:G")
      : (await (await getSheetsClient()).spreadsheets.values.get({ spreadsheetId: await getDatabaseSpreadsheetId(), range: "ContractItems!A2:G" })).data.values;
    const itemsByContract = new Map<string, { frequency: string }[]>();
    for (const item of itemValues ?? []) {
      if (!item[0] || !item[1]) continue;
      const items = itemsByContract.get(String(item[1])) ?? [];
      items.push({ frequency: String(item[5] ?? "Monthly") });
      itemsByContract.set(String(item[1]), items);
    }

    const notes = await getContractNotes();
    return rows.map((row, index): Contract => {
      const legacyText = String(row[9] ?? "").trim();
      const noteHistory = sortContractNotes([
        ...notes.filter(note => note.contractId === String(row[0])),
        ...(legacyText ? [{ id: `legacy:${row[0]}`, contractId: String(row[0]), text: legacyText }] : []),
      ]);
      return {
        id: row[0] || `CTR-${String(index + 1).padStart(4, "0")}`,
        companyId: row[1] || "",
        forCompanyId: String(row[16] ?? "").trim() || undefined,
        description: row[2] || undefined,
        agreementType: (row[3] as AgreementType) || "Contract",
        poNumber: row[4] || "",
        startDate: row[5] || "",
        endDate: row[6] || "",
        status: (row[7] as ContractStatus) || "Active",
        monthlyServiceFee:
          row[8] !== undefined && row[8] !== ""
            ? parseFloat(String(row[8]).replace(/[₱$,]/g, "")) || undefined
            : undefined,
        notes: noteHistory.map(note => note.text).join("\n\n") || undefined,
        noteHistory,
        softCopyDriveLink: String(row[10] ?? "").trim() || undefined,
        scannedSignedCopyDriveLink: String(row[11] ?? "").trim() || undefined,
        paperworkStatus: row[13] === "Complete" ? "Complete" : "Pending",
        notarizedHardcopyStatus: row[14] === "Yes" ? "Yes" : row[14] === "No" ? "No" : "Unknown",
        serviceFeeFrequency: serviceFrequencyForItems(itemsByContract.get(String(row[0])) ?? [], row[12] === "Quarterly" ? "Quarterly" : "Monthly"),
        ...(toPmsCycleStart(row[15]) ? { pmsCycleStart: toPmsCycleStart(row[15]) } : {}),
      };
    });
  } catch (error) {
    console.error("Failed to fetch contracts from Google Sheets:", error);
    throw error;
  }
}

function newContractRow(contractId: string, payload: CreateContractPayload): (string | number)[] {
  return [
    contractId,
    payload.companyId || "",
    payload.description || "",
    payload.agreementType || "Contract",
    payload.poNumber || "",
    payload.startDate || "",
    payload.endDate || "",
    payload.status || "Active",
    payload.monthlyServiceFee ?? "",
    "", // J: Legacy notes; new entries live in ContractNotes.
    "", // K: SoftCopyDriveLink
    "", // L: ScannedSignedCopyDriveLink
    payload.serviceFeeFrequency ?? "Monthly", // M
    payload.paperworkStatus ?? "Pending", // N
    payload.notarizedHardcopyStatus ?? "Unknown", // O
    payload.pmsCycleStart || "", // P
    payload.forCompanyId || "", // Q: ForCompanyId
  ];
}

function createdContract(contractId: string, payload: CreateContractPayload, noteHistory: NonNullable<Contract["noteHistory"]>): Contract {
  return {
    id: contractId,
    companyId: payload.companyId,
    forCompanyId: payload.forCompanyId || undefined,
    description: payload.description,
    agreementType: payload.agreementType,
    poNumber: payload.poNumber,
    startDate: payload.startDate,
    endDate: payload.endDate,
    status: payload.status,
    monthlyServiceFee: payload.monthlyServiceFee,
    serviceFeeFrequency: payload.serviceFeeFrequency ?? "Monthly",
    paperworkStatus: payload.paperworkStatus ?? "Pending",
    notarizedHardcopyStatus: payload.notarizedHardcopyStatus ?? "Unknown",
    ...(payload.pmsCycleStart ? { pmsCycleStart: payload.pmsCycleStart } : {}),
    notes: payload.notes,
    noteHistory,
  };
}

/**
 * POST: Appends a new contract header row using CompanyId.
 */
export async function addContract(
  payload: CreateContractPayload,
): Promise<Contract> {
  try {
    await assertContractForCompany(payload.companyId, payload.forCompanyId);
    if (isPostgresBackend()) return await writeMasterData("Contracts", async () => {
      const ids = await txQuery<{ contract_id: string }>("select contract_id from aic.contracts");
      const contractId = nextContractId(ids.map((row) => row.contract_id));
      await upsertSheetRows(CONTRACTS_SHEET, SHEET_COLUMNS.Contracts.headers, [newContractRow(contractId, payload)]);
      const noteHistory = payload.notes?.trim() ? [await insertContractNotePg(contractId, payload.notes)] : [];
      return createdContract(contractId, payload, noteHistory);
    });
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    const existingResponse = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: CONTRACTS_RANGE,
    });
    const existingRows = existingResponse.data.values || [];

    const existingIds = existingRows.map((row) => String(row[0] ?? "").trim());
    const duplicates = duplicateContractIds(existingIds);
    if (duplicates.length) throw new ContractConflictError(`Duplicate ContractId values already exist: ${duplicates.join(", ")}. Creation was stopped.`);
    const contractId = nextContractId(existingIds);

    // Best-effort conflict check immediately before append. Google Sheets does
    // not provide a compare-and-swap transaction, so simultaneous requests can
    // still race between this read and the append.
    const latestResponse = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${CONTRACTS_SHEET}!A2:A` });
    const latestIds = (latestResponse.data.values ?? []).map((row) => String(row[0] ?? "").trim());
    if (latestIds.includes(contractId)) throw new ContractConflictError(`ContractId ${contractId} already exists. Please retry creation.`);

    const newRowValues = newContractRow(contractId, payload);

    const noteHistory = payload.notes?.trim()
      ? await appendContractWithInitialNote(newRowValues, payload.notes)
      : [];
    if (!noteHistory.length) await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: CONTRACTS_RANGE,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [newRowValues] },
    });

    return createdContract(contractId, payload, noteHistory);
  } catch (error) {
    console.error("Failed to create contract in Google Sheets:", error);
    throw error;
  }
}

/**
 * PUT: Updates an existing contract header row by Contract ID.
 */
export async function updateContractInSheets(
  payload: UpdateContractPayload,
): Promise<Contract> {
  if (payload.notes !== undefined) throw new ContractNoteError("Use individual note actions to add, edit, or delete notes.");
  return isPostgresBackend() ? writeMasterData("Contracts", () => saveUpdatedContract(payload)) : saveUpdatedContract(payload);
}

async function saveUpdatedContract(payload: UpdateContractPayload): Promise<Contract> {
  try {
    const contracts = await getContracts();
    const rowIndex = contracts.findIndex((c) => c.id === payload.id);
    if (rowIndex === -1) {
      throw new Error(`Contract with ID ${payload.id} not found.`);
    }
    // A new customer invalidates the stored FOR client unless a new one is sent.
    if (payload.forCompanyId === undefined && payload.companyId !== undefined && payload.companyId !== contracts[rowIndex].companyId && contracts[rowIndex].forCompanyId) {
      payload = { ...payload, forCompanyId: "" };
    }
    if (typeof payload.forCompanyId === "string") payload = { ...payload, forCompanyId: payload.forCompanyId.trim() };
    const effectiveCompanyId = payload.companyId ?? contracts[rowIndex].companyId;
    // Only a changed value is validated, so a client later re-pointed elsewhere doesn't block unrelated edits.
    if (payload.forCompanyId && (payload.forCompanyId !== (contracts[rowIndex].forCompanyId || "") || effectiveCompanyId !== contracts[rowIndex].companyId)) {
      await assertContractForCompany(effectiveCompanyId, payload.forCompanyId);
    }

    const rowNumber = rowIndex + 2; // Offset for header row
    const updateRange = `${CONTRACTS_SHEET}!A${rowNumber}:I${rowNumber}`;
    const existing = contracts[rowIndex];

    const updatedValues = [
      existing.id,
      payload.companyId !== undefined ? payload.companyId : existing.companyId,
      payload.description !== undefined ? payload.description : (existing.description || ""),
      payload.agreementType !== undefined
        ? payload.agreementType
        : existing.agreementType,
      payload.poNumber !== undefined ? payload.poNumber : (existing.poNumber || ""),
      payload.startDate !== undefined ? payload.startDate : existing.startDate,
      payload.endDate !== undefined ? payload.endDate : existing.endDate,
      payload.status !== undefined ? payload.status : existing.status,
      payload.monthlyServiceFee !== undefined
        ? payload.monthlyServiceFee
        : (existing.monthlyServiceFee ?? ""),
    ];

    // Columns M..Q are written only when sent.
    const extras = ([[12, "M", payload.serviceFeeFrequency], [13, "N", payload.paperworkStatus], [14, "O", payload.notarizedHardcopyStatus], [15, "P", payload.pmsCycleStart], [16, "Q", payload.forCompanyId]] as const)
      .filter(([, , value]) => value !== undefined);

    if (isPostgresBackend()) {
      const headers = SHEET_COLUMNS.Contracts.headers;
      await upsertSheetRows(CONTRACTS_SHEET, [...headers.slice(0, 9), ...extras.map(([index]) => headers[index])], [[...updatedValues, ...extras.map(([, , value]) => value)]]);
    } else {
      const sheets = await getSheetsClient();
      const spreadsheetId = await getDatabaseSpreadsheetId();
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: updateRange,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [updatedValues] },
      });
      for (const [, column, value] of extras) {
        await sheets.spreadsheets.values.update({ spreadsheetId, range: `${CONTRACTS_SHEET}!${column}${rowNumber}`, valueInputOption: "RAW", requestBody: { values: [[value]] } });
      }
    }

    return {
      ...existing,
      id: existing.id,
      paperworkStatus: payload.paperworkStatus ?? existing.paperworkStatus,
      notarizedHardcopyStatus: payload.notarizedHardcopyStatus ?? existing.notarizedHardcopyStatus,
      companyId: String(updatedValues[1]),
      description: String(updatedValues[2]) || undefined,
      agreementType: updatedValues[3] as AgreementType,
      poNumber: String(updatedValues[4]) || undefined,
      startDate: String(updatedValues[5]),
      endDate: String(updatedValues[6]),
      status: updatedValues[7] as ContractStatus,
      monthlyServiceFee:
        updatedValues[8] !== undefined && updatedValues[8] !== ""
          ? Number(updatedValues[8]) || undefined
          : undefined,
      notes: existing.notes,
      noteHistory: existing.noteHistory,
      serviceFeeFrequency: payload.serviceFeeFrequency ?? existing.serviceFeeFrequency,
      pmsCycleStart: payload.pmsCycleStart !== undefined ? payload.pmsCycleStart || undefined : existing.pmsCycleStart,
      forCompanyId: payload.forCompanyId !== undefined ? payload.forCompanyId || undefined : existing.forCompanyId,
    };
  } catch (error) {
    console.error(`Failed to update contract ${payload.id}:`, error);
    throw error;
  }
}

/** Stores a Drive link for one of the two contract document copies. */
export async function updateContractDocumentLink(
  id: string,
  documentType: "soft" | "signed",
  fileLink: string,
): Promise<void> {
  if (isPostgresBackend()) return writeMasterData("Contracts", async () => {
    const column = documentType === "soft" ? "soft_copy_link" : "signed_copy_link";
    const saved = await txQuery(`update aic.contracts set ${column} = $2 where contract_id = $1 returning contract_id`, [id, fileLink]);
    if (!saved.length) throw new Error(`Contract with ID ${id} not found.`);
  });
  const sheets = await getSheetsClient();
  const spreadsheetId = await getDatabaseSpreadsheetId();
  const contracts = await getContracts();
  const rowIndex = contracts.findIndex((contract) => contract.id === id);
  if (rowIndex < 0) throw new Error(`Contract with ID ${id} not found.`);

  // Preserve existing headers and Notes in column J; only update the selected link cell.
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${CONTRACTS_SHEET}!${documentType === "soft" ? "K" : "L"}${rowIndex + 2}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[fileLink]] },
  });
}

/** Same refusal rule as the Sheets path; then the contract and its child records go together. */
async function deleteContractPg(id: string): Promise<void> {
  const [serviceRows, salesRows, releaseRows] = await Promise.all([
    sheetRowsForRange("ServiceInvoices!A2:K"), sheetRowsForRange("SalesInvoices!A2:K"), sheetRowsForRange("ContractReleases!A2:M"),
  ]);
  const blocker = contractDeleteBlocker(id, { invoiceRows: [...serviceRows, ...salesRows], releaseRows });
  if (blocker) throw new ContractConflictError(blocker);
  await txQuery("delete from aic.contract_releases where contract_id = $1", [id]);
  await txQuery("delete from aic.contract_period_summary where contract_item_id in (select contract_item_id from aic.contract_items where contract_id = $1)", [id]);
  for (const table of ["contract_notes", "contract_items", "contracts"]) await txQuery(`delete from aic.${table} where contract_id = $1`, [id]);
}

/**
 * DELETE: Actually deletes the contract row (shift) and cascades to child
 * rows in ContractItems and ContractReleases sheets via batchUpdate.
 */
export async function deleteContractFromSheets(id: string): Promise<void> {
  if (isPostgresBackend()) return writeMasterData("Contracts", () => deleteContractPg(id));
  try {
    const sheets = await getSheetsClient();
    const spreadsheetId = await getDatabaseSpreadsheetId();

    // Resolve sheet IDs for the three relevant tabs.
    const spreadsheet = await sheets.spreadsheets.get({ spreadsheetId });
    const sheetsList = spreadsheet.data.sheets || [];
    const resolveSheetId = (title: string): number | undefined => {
        const sid = sheetsList.find((s) => s.properties?.title === title)
          ?.properties?.sheetId;
        return sid ?? undefined;
      };

    const contractSheetId = resolveSheetId(CONTRACTS_SHEET);
    if (contractSheetId === undefined)
      throw new Error(`Sheet "${CONTRACTS_SHEET}" not found.`);

    const itemSheetId = resolveSheetId("ContractItems");
    const releaseSheetId = resolveSheetId("ContractReleases");
    const noteSheetId = resolveSheetId(CONTRACT_NOTES_TAB);

    // Read all raw rows so indices map 1:1 to the sheet.
    const [contractRes, itemRes, releaseRes, noteRes] = await Promise.all([
      sheets.spreadsheets.values.get({ spreadsheetId, range: CONTRACTS_RANGE }),
      itemSheetId !== undefined
        ? sheets.spreadsheets.values.get({ spreadsheetId, range: "ContractItems!A2:F" })
        : Promise.resolve(null),
      releaseSheetId !== undefined
        ? sheets.spreadsheets.values.get({ spreadsheetId, range: "ContractReleases!A2:M" })
        : Promise.resolve(null),
      noteSheetId !== undefined
        ? sheets.spreadsheets.values.get({ spreadsheetId, range: `${CONTRACT_NOTES_TAB}!A2:E` })
        : Promise.resolve(null),
    ]);

    const contractRows = contractRes.data.values || [];
    const itemRows = itemRes?.data?.values || [];
    const releaseRows = releaseRes?.data?.values || [];

    // Find the contract row.
    const contractMatches = contractRows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => String(row[0] || "").trim() === id);
    if (contractMatches.length === 0) return;
    if (contractMatches.length > 1) {
      throw new ContractConflictError(
        `Cannot safely delete ${id}: ${contractMatches.length} parent rows share this ContractId.`,
      );
    }
    const contractIdx = contractMatches[0].index;

    // Refuse to remove a contract that invoices or live releases still reference.
    const invoiceRanges = ["ServiceInvoices", "SalesInvoices"].filter((title) => resolveSheetId(title) !== undefined).map((title) => `${title}!A2:K`);
    const invoiceRes = invoiceRanges.length
      ? await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges: invoiceRanges })
      : null;
    const invoiceRows = (invoiceRes?.data.valueRanges ?? []).flatMap((range) => range.values ?? []);
    const blocker = contractDeleteBlocker(id, { invoiceRows, releaseRows });
    if (blocker) throw new ContractConflictError(blocker);

    const requests: sheets_v4.Schema$Request[] = [];

    // 1) Delete the contract row itself.
    requests.push({
      deleteDimension: {
        range: {
          sheetId: contractSheetId,
          dimension: "ROWS",
          startIndex: contractIdx + 1, // row 0 = header, so data row i → sheet row i+1
          endIndex: contractIdx + 2,
        },
      },
    });

    // 2) Cascade: delete all ContractItems that reference this contract.
    if (itemSheetId !== undefined) {
      itemRows
        .map((row, i) => ({ row, i }))
        .filter(({ row }) => String(row[1] || "").trim() === id)
        .sort((a, b) => b.i - a.i) // delete bottom-up so indices stay valid
        .forEach(({ i }) => {
          requests.push({
            deleteDimension: {
              range: {
                sheetId: itemSheetId,
                dimension: "ROWS",
                startIndex: i + 1,
                endIndex: i + 2,
              },
            },
          });
        });
    }

    // 3) Cascade: delete all ContractReleases that reference this contract.
    if (releaseSheetId !== undefined) {
      releaseRows
        .map((row, i) => ({ row, i }))
        .filter(({ row }) => String(row[2] || "").trim() === id) // column C = ContractId
        .sort((a, b) => b.i - a.i)
        .forEach(({ i }) => {
          requests.push({
            deleteDimension: {
              range: {
                sheetId: releaseSheetId,
                dimension: "ROWS",
                startIndex: i + 1,
                endIndex: i + 2,
              },
            },
          });
        });
    }

    // Retain note IDs so appends cannot reuse rows held by older in-flight requests.
    if (noteSheetId !== undefined) (noteRes?.data.values ?? []).forEach((row, i) => {
      if (String(row[1] ?? "") === id) requests.push({ updateCells: {
        range: { sheetId: noteSheetId, startRowIndex: i + 1, endRowIndex: i + 2, startColumnIndex: 0, endColumnIndex: 5 },
        rows: [{ values: [String(row[0]), "", "", "", ""].map(value => ({ userEnteredValue: { stringValue: value } })) }],
        fields: "userEnteredValue",
      } });
    });
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests },
    });
  } catch (error) {
    console.error(`Failed to delete contract row ${id}:`, error);
    throw error;
  }
}
