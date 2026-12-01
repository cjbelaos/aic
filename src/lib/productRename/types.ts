// Plain types for bulk product rename.
// Self-contained (no "@/" aliases) so native-TypeScript tests can import it.

/** Bad input from the caller (empty list, too many rows); routes answer 400. */
export class RenameInputError extends Error {}

export const MAX_RENAME_ROWS = 500;

export interface CellEdit { sheet: string; rowNumber: number; column: string; oldValue: string; newValue: string }

export interface RenameRequestRow { line: number; code: string; newName: string; confirmStock: boolean }

export interface RenameProduct {
  productId: string; productCode: string; productName: string; status: "active" | "inactive";
  /** Sheet row in the Products tab (header is row 1). */
  rowNumber: number;
  /** Stock on hand summed over every warehouse. */
  onHand: number;
}

export type NameCopyKind = "purchaseRequestItem" | "deliveryItem" | "quotationDetail" | "purchaseOrderItem" | "salesOrderItem" | "proformaItem";

/**
 * One stored copy of a product name on a document line.
 * Sales Order copies have `rowNumber` 0, `column` "ProductNameSnapshot" | "Description" and `itemId` = SalesOrderItemId.
 * Proforma copies have `rowNumber` 0, `column` "productName", `documentId` = proforma id and `itemId` = the line salesOrderItemId.
 */
export interface NameCopy {
  kind: NameCopyKind; sheet: string; rowNumber: number; column: string;
  productId: string; productCode: string; value: string;
  documentId: string; documentNo: string; itemId?: string;
}

export interface RenameSnapshot {
  products: RenameProduct[];
  copies: NameCopy[];
  salesOrderVersions: Record<string, number>;
}

export type RenameRowStatus = "ok" | "noop" | "needs_stock_confirm" | "blocked";

export interface RenameRowResult {
  row: RenameRequestRow; status: RenameRowStatus; reason: string;
  productId: string; oldName: string; newName: string;
  changes: NameCopy[]; kept: NameCopy[];
}

export interface SalesOrderRenameEdit {
  salesOrderId: string; expectedVersion: number;
  items: { itemId: string; productNameSnapshot?: string; description?: string }[];
}

export interface ProformaRenameEdit {
  proformaId: string;
  lines: { salesOrderItemId: string; oldName: string; newName: string }[];
}

export interface RenamePlan {
  rows: RenameRowResult[];
  cellEdits: CellEdit[];
  salesOrderEdits: SalesOrderRenameEdit[];
  proformaEdits: ProformaRenameEdit[];
}

export interface RenameResult {
  renameId: string;
  status: "completed" | "partial";
  renamed: number;
  rows: RenameRowResult[];
  failures: string[];
}
