import { getCompanies } from "@/lib/companySheets";
import { getDatabaseSpreadsheetId, getSheetsClient } from "@/lib/googleSheets";
import { getProductsOnly } from "@/lib/productSheets";
import { isPostgresBackend } from "@/lib/db/postgres";
import { upsertSheetRows } from "@/lib/db/sheetWrites";
import { writeMasterData } from "@/lib/masterDataTransaction";
import { bool, col, iso, ref, sheetRows } from "@/lib/db/sheetRows";
import {
  isMissingSheetError,
  nextStableId,
  parseSheetBoolean,
  parseSheetNumber,
  rowNumberFromStableId,
} from "@/lib/sheets.utils";
import type {
  CreateSupplierProductPayload,
  SupplierProduct,
  UpdateSupplierProductPayload,
} from "@/types/supplier-product";

export const SUPPLIER_PRODUCTS_SHEET = "SupplierProducts";
const RANGE = `${SUPPLIER_PRODUCTS_SHEET}!A2:M`;
const SUPPLIER_HEADERS = ["SupplierProductId", "ProductId", "SupplierId", "SupplierProductCode", "SupplierProductName", "SupplierDescription", "CostPerUnit", "IsPreferredSupplier", "Status", "CreatedAt", "CreatedBy", "UpdatedAt", "UpdatedBy"];
function nextPostgresSupplierId(ids: string[]): string {
  const max = ids.reduce((n, id) => {
    const match = /^SP-(\d+)(?:~r(\d+))?$/i.exec(id);
    return match ? Math.max(n, Number(match[1]), Number(match[2] ?? 0)) : n;
  }, 0);
  return `SP-${String(max + 1).padStart(6, "0")}`;
}

function fromRow(row: unknown[]): SupplierProduct {
  return {
    supplierProductId: String(row[0] ?? "").trim(), productId: String(row[1] ?? "").trim(),
    supplierId: String(row[2] ?? "").trim(), supplierProductCode: String(row[3] ?? "").trim() || undefined,
    supplierProductName: String(row[4] ?? "").trim(), supplierDescription: String(row[5] ?? "").trim() || undefined,
    costPerUnit: parseSheetNumber(row[6]), isPreferredSupplier: parseSheetBoolean(row[7]),
    status: String(row[8] ?? "active").toLowerCase() === "inactive" ? "inactive" : "active",
    createdAt: String(row[9] ?? ""), createdBy: String(row[10] ?? ""),
    updatedAt: String(row[11] ?? "") || undefined, updatedBy: String(row[12] ?? "") || undefined,
  };
}

function toRow(p: SupplierProduct): Array<string | number | boolean> {
  return [p.supplierProductId, p.productId, p.supplierId, p.supplierProductCode ?? "", p.supplierProductName,
    p.supplierDescription ?? "", p.costPerUnit, p.isPreferredSupplier, p.status, p.createdAt, p.createdBy,
    p.updatedAt ?? "", p.updatedBy ?? ""];
}

export async function getSupplierProducts(filters?: { productId?: string; supplierId?: string; status?: string }): Promise<SupplierProduct[]> {
  try {
    const rows = isPostgresBackend()
      ? await sheetRows("aic.supplier_products", [col("supplier_product_id"), ref("product_id", "ProductId"), ref("supplier_id", "SupplierId"), col("supplier_product_code"), col("supplier_product_name"), col("supplier_description"), col("cost_per_unit"), bool("is_preferred_supplier"), col("status"), iso("created_at"), col("created_by"), iso("updated_at"), col("updated_by")])
      : (await (await getSheetsClient()).spreadsheets.values.get({ spreadsheetId: await getDatabaseSpreadsheetId(), range: RANGE })).data.values;
    return (rows ?? []).map(fromRow).filter((p) => p.supplierProductId)
      .filter((p) => !filters?.productId || p.productId === filters.productId)
      .filter((p) => !filters?.supplierId || p.supplierId === filters.supplierId)
      .filter((p) => !filters?.status || p.status === filters.status);
  } catch (error) {
    if (isMissingSheetError(error)) return [];
    throw error;
  }
}

async function validateReferences(payload: CreateSupplierProductPayload): Promise<void> {
  const [products, companies] = isPostgresBackend()
    ? [await getProductsOnly(), await getCompanies()]
    : await Promise.all([getProductsOnly(), getCompanies()]);
  if (!products.some((p) => p.productId === payload.productId)) throw new Error(`Product "${payload.productId}" was not found in Products.`);
  const supplier = companies.find((c) => c.companyId === payload.supplierId);
  if (!supplier || !["Supplier", "Both"].includes(supplier.companyType)) throw new Error(`Supplier "${payload.supplierId}" was not found.`);
}

export async function addSupplierProduct(payload: CreateSupplierProductPayload, actor: string): Promise<SupplierProduct> {
  if (isPostgresBackend()) return writeMasterData(SUPPLIER_PRODUCTS_SHEET, async () => {
    await validateReferences(payload);
    const existing = await getSupplierProducts();
    if (payload.isPreferredSupplier && existing.some(p => p.productId === payload.productId && p.status === "active" && p.isPreferredSupplier)) throw new Error("This product already has an active preferred supplier.");
    const record: SupplierProduct = { ...payload, supplierProductName: payload.supplierProductName.trim(), supplierProductId: nextPostgresSupplierId(existing.map(p => p.supplierProductId)), createdAt: new Date().toISOString(), createdBy: actor };
    await upsertSheetRows(SUPPLIER_PRODUCTS_SHEET, SUPPLIER_HEADERS, [toRow(record)]);
    return record;
  }, actor);
  await validateReferences(payload);
  const existing = await getSupplierProducts();
  if (payload.isPreferredSupplier && existing.some((p) => p.productId === payload.productId && p.status === "active" && p.isPreferredSupplier)) {
    throw new Error("This product already has an active preferred supplier.");
  }
  const record: SupplierProduct = { ...payload, supplierProductName: payload.supplierProductName.trim(),
    supplierProductId: nextStableId("SP", existing.map((p) => p.supplierProductId)), createdAt: new Date().toISOString(), createdBy: actor };
  const sheets = await getSheetsClient(); const spreadsheetId = await getDatabaseSpreadsheetId();
  await sheets.spreadsheets.values.append({ spreadsheetId, range: RANGE, valueInputOption: "USER_ENTERED", requestBody: { values: [toRow(record)] } });
  return record;
}

export async function updateSupplierProduct(payload: UpdateSupplierProductPayload, actor: string): Promise<SupplierProduct> {
  if (isPostgresBackend()) return writeMasterData(SUPPLIER_PRODUCTS_SHEET, async () => {
    const existing = await getSupplierProducts();
    const current = existing.find(p => p.supplierProductId === payload.supplierProductId);
    if (!current) throw new Error(`Supplier product "${payload.supplierProductId}" was not found.`);
    const updated: SupplierProduct = { ...current, ...payload, updatedAt: new Date().toISOString(), updatedBy: actor };
    await validateReferences(updated);
    if (updated.isPreferredSupplier && updated.status === "active" && existing.some(p => p.supplierProductId !== updated.supplierProductId && p.productId === updated.productId && p.status === "active" && p.isPreferredSupplier)) throw new Error("This product already has an active preferred supplier.");
    await upsertSheetRows(SUPPLIER_PRODUCTS_SHEET, SUPPLIER_HEADERS, [toRow(updated)]);
    return updated;
  }, actor);
  const existing = await getSupplierProducts();
  const current = existing.find((p) => p.supplierProductId === payload.supplierProductId);
  if (!current) throw new Error(`Supplier product "${payload.supplierProductId}" was not found.`);
  const updated: SupplierProduct = { ...current, ...payload, updatedAt: new Date().toISOString(), updatedBy: actor };
  await validateReferences(updated);
  if (updated.isPreferredSupplier && updated.status === "active" && existing.some((p) => p.supplierProductId !== updated.supplierProductId && p.productId === updated.productId && p.status === "active" && p.isPreferredSupplier)) {
    throw new Error("This product already has an active preferred supplier.");
  }
  const row = rowNumberFromStableId(payload.supplierProductId, existing.map((p) => p.supplierProductId));
  const sheets = await getSheetsClient(); const spreadsheetId = await getDatabaseSpreadsheetId();
  await sheets.spreadsheets.values.update({ spreadsheetId, range: `${SUPPLIER_PRODUCTS_SHEET}!A${row}:M${row}`, valueInputOption: "USER_ENTERED", requestBody: { values: [toRow(updated)] } });
  return updated;
}

export async function deactivateSupplierProduct(id: string, actor: string): Promise<SupplierProduct> {
  return updateSupplierProduct({ supplierProductId: id, status: "inactive" }, actor);
}
