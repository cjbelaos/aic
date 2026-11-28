import { getSheetsClient, getDatabaseSpreadsheetId } from "@/lib/googleSheets";
import { isPostgresBackend } from "@/lib/db/postgres";
import { sheetRowsForRange } from "@/lib/db/sheetRows";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { deleteMasterRecord, writeMasterData } from "@/lib/masterDataTransaction";
import type {
  Department,
  CreateDepartmentInput,
  UpdateDepartmentInput,
} from "@/types/department";

const SHEET_NAME = "Departments";
const RANGE = `${SHEET_NAME}!A2:B`; // departmentId (number), departmentName

async function getSpreadsheetId(): Promise<string> {
  return await getDatabaseSpreadsheetId();
}

function rowToDepartment(row: string[]): Department | null {
  const name = (row[1] || "").trim();
  if (!name) return null;
  return {
    departmentId: parseInt(row[0] || "0", 10),
    departmentName: name,
  };
}

async function readSheetDepartments() {
  const spreadsheetId = await getSpreadsheetId();
  const sheets = await getSheetsClient();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: RANGE,
  });
  return res.data.values || [];
}

export async function getDepartments(): Promise<Department[]> {
  const rows = isPostgresBackend() ? await sheetRowsForRange(RANGE) : await readSheetDepartments();
  return rows
    .map(rowToDepartment)
    .filter((d): d is Department => d !== null && d.departmentId > 0);
}

export async function getDepartmentById(
  id: number,
): Promise<Department | null> {
  const departments = await getDepartments();
  return departments.find((d) => d.departmentId === id) ?? null;
}

export async function addDepartment(
  input: CreateDepartmentInput,
): Promise<Department> {
  if (isPostgresBackend()) return writeMasterData(SHEET_NAME, () => saveNewDepartment(input));
  return saveNewDepartment(input);
}

async function saveNewDepartment(input: CreateDepartmentInput): Promise<Department> {
  const spreadsheetId = isPostgresBackend() ? undefined : await getSpreadsheetId();
  const name = input.departmentName.trim();
  if (!name) throw new Error("Department name is required.");

  const existing = await getDepartments();
  const maxId = existing.reduce((max, d) => Math.max(max, d.departmentId), 0);
  const dept: Department = {
    departmentId: maxId + 1,
    departmentName: name,
  };

  const values = [[String(dept.departmentId), dept.departmentName]];
  if (isPostgresBackend()) {
    await upsertSheetRows(SHEET_NAME, ["DepartmentId", "DepartmentName"], values);
    return dept;
  }
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${SHEET_NAME}!A:B`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values,
    },
  });

  return dept;
}

export async function updateDepartment(
  id: number,
  input: UpdateDepartmentInput,
): Promise<Department> {
  if (isPostgresBackend()) return writeMasterData(SHEET_NAME, () => saveUpdatedDepartment(id, input));
  return saveUpdatedDepartment(id, input);
}

async function saveUpdatedDepartment(id: number, input: UpdateDepartmentInput): Promise<Department> {
  const spreadsheetId = isPostgresBackend() ? undefined : await getSpreadsheetId();
  const departments = await getDepartments();
  const rowIndex = departments.findIndex((d) => d.departmentId === id);
  if (rowIndex === -1) throw new Error("Department not found.");

  const rowNumber = rowIndex + 2; // +2 for header offset
  const current = departments[rowIndex];

  const updated: Department = {
    departmentId: current.departmentId,
    departmentName:
      input.departmentName !== undefined
        ? input.departmentName.trim()
        : current.departmentName,
  };

  const values = [[String(updated.departmentId), updated.departmentName]];
  if (isPostgresBackend()) {
    await upsertSheetRows(SHEET_NAME, ["DepartmentId", "DepartmentName"], values);
    return updated;
  }
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${SHEET_NAME}!A${rowNumber}:B${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values,
    },
  });

  return updated;
}

export async function deleteDepartment(id: number): Promise<void> {
  if (isPostgresBackend()) return writeMasterData(SHEET_NAME, () =>
    deleteMasterRecord("delete from aic.departments where department_id = $1 returning department_id", id, "Department"));
  const spreadsheetId = await getSpreadsheetId();
  const departments = await getDepartments();
  const rowIndex = departments.findIndex((d) => d.departmentId === id);
  if (rowIndex === -1) throw new Error("Department not found.");

  const rowNumber = rowIndex + 2;

  const sheets = await getSheetsClient();
  const spreadsheet = await sheets.spreadsheets.get({ spreadsheetId });
  const sheet = spreadsheet.data.sheets?.find(
    (s) => s.properties?.title === SHEET_NAME,
  );
  const sheetId = sheet?.properties?.sheetId;
  if (sheetId === undefined)
    throw new Error(`Sheet "${SHEET_NAME}" not found.`);

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId,
              dimension: "ROWS",
              startIndex: rowNumber - 1,
              endIndex: rowNumber,
            },
          },
        },
      ],
    },
  });
}
