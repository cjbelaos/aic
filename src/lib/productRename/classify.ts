// Pure rules for bulk product rename: parse the pasted list, then decide per row
// what is renamed, kept, skipped or blocked. No I/O.

import { MAX_RENAME_ROWS, RenameInputError } from "./types.ts";
import type {
  CellEdit, NameCopy, ProformaRenameEdit, RenamePlan, RenameProduct, RenameRequestRow, RenameRowResult,
  RenameSnapshot, SalesOrderRenameEdit,
} from "./types.ts";

/** Trim, collapse inner whitespace, uppercase: how product names are stored and compared. */
export const normalizeName = (value: string): string => value.trim().replace(/\s+/g, " ").toUpperCase();
const codeKey = (value: string): string => value.trim().toLowerCase();

/** One row per non-blank line: `code<TAB>name` or `code,name` (split on the first tab, else the first comma only). */
export function parseRenameInput(text: string): RenameRequestRow[] {
  const rows: RenameRequestRow[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    if (!raw.trim()) return;
    const cut = raw.includes("\t") ? raw.indexOf("\t") : raw.indexOf(",");
    const code = (cut < 0 ? raw : raw.slice(0, cut)).trim();
    const newName = cut < 0 ? "" : raw.slice(cut + 1).trim();
    if (["code", "product code"].includes(code.toLowerCase())) return;
    rows.push({ line: index + 1, code, newName, confirmStock: false });
  });
  return rows;
}

/** Request body to rows: parses the text and marks the codes the admin confirmed for stock. */
export function rowsFromRequest(body: { text?: unknown; confirmStock?: unknown }): RenameRequestRow[] {
  if (typeof body.text !== "string") throw new RenameInputError("Paste the list of product codes and new names.");
  const rows = parseRenameInput(body.text);
  if (!rows.length) throw new RenameInputError("The list is empty. Use one line per product: code, new name.");
  if (rows.length > MAX_RENAME_ROWS) throw new RenameInputError(`Too many rows (${rows.length}). Rename at most ${MAX_RENAME_ROWS} products at a time.`);
  const confirmed = new Set((Array.isArray(body.confirmStock) ? body.confirmStock : []).map((code) => codeKey(String(code))));
  return rows.map((row) => ({ ...row, confirmStock: confirmed.has(codeKey(row.code)) }));
}

function belongsTo(copy: NameCopy, product: RenameProduct, oldNameIsUnique: boolean): boolean {
  if (copy.productId) return copy.productId === product.productId;
  if (copy.productCode) return codeKey(copy.productCode) === codeKey(product.productCode);
  // A proforma line with no product link can only be matched by its name, and only when that name is unambiguous.
  return copy.kind === "proformaItem" && oldNameIsUnique;
}

function blockedRow(row: RenameRequestRow, reason: string, product?: RenameProduct): RenameRowResult {
  return {
    row, status: "blocked", reason, productId: product?.productId ?? "", oldName: product?.productName ?? "",
    newName: normalizeName(row.newName), changes: [], kept: [],
  };
}

type ProformaLine = ProformaRenameEdit["lines"][number];

/**
 * Renames the proforma lines that still carry the old name (same normalisation as planning) by mutating `items`.
 * Lines that no longer match come back in `missing` so the caller can report them instead of dropping them.
 */
export function applyProformaLineRenames(
  items: { salesOrderItemId: string; productName: string }[], lines: readonly ProformaLine[],
): { applied: ProformaLine[]; missing: ProformaLine[] } {
  const applied: ProformaLine[] = [];
  const missing: ProformaLine[] = [];
  for (const line of lines) {
    const item = items.find((c) => c.salesOrderItemId === line.salesOrderItemId && normalizeName(c.productName) === normalizeName(line.oldName));
    if (!item) { missing.push(line); continue; }
    applied.push({ ...line, oldName: item.productName });
    item.productName = line.newName;
  }
  return { applied, missing };
}

/** Ok rows whose documents failed (Sales Order / proforma ids) or whose planned cell was skipped keep their old name so a re-run finishes them. */
export function rowsHeldBack(okRows: readonly RenameRowResult[], failedDocumentIds: ReadonlySet<string>, skippedEdits: readonly CellEdit[]): RenameRowResult[] {
  const skipped = new Set(skippedEdits.map((e) => `${e.sheet}!${e.column}${e.rowNumber}`));
  return okRows.filter((r) => r.changes.some((c) => failedDocumentIds.has(c.documentId) || skipped.has(`${c.sheet}!${c.column}${c.rowNumber}`)));
}

type SalesOrderItemEdit = { itemId: string; productNameSnapshot?: string; description?: string };

export function planRename(snapshot: RenameSnapshot, rows: RenameRequestRow[]): RenamePlan {
  const byCode = new Map(snapshot.products.map((p) => [codeKey(p.productCode), p]));
  const seenCodes = new Set<string>();
  const claimedNames = new Map<string, string>(); // normalized new name -> product code that claimed it
  const results: RenameRowResult[] = [];
  const cellEdits: CellEdit[] = [];
  const soEdits = new Map<string, Map<string, SalesOrderItemEdit>>();
  const pfEdits = new Map<string, ProformaRenameEdit>();

  for (const row of rows) {
    const key = codeKey(row.code);
    const newName = normalizeName(row.newName);
    if (!key) { results.push(blockedRow(row, "Product code is missing.")); continue; }
    if (!newName) { results.push(blockedRow(row, "New name is empty.", byCode.get(key))); continue; }
    if (seenCodes.has(key)) { results.push(blockedRow(row, `Code ${row.code.trim()} appears more than once in the list.`, byCode.get(key))); continue; }
    seenCodes.add(key);
    const product = byCode.get(key);
    if (!product) { results.push(blockedRow(row, `No product has code ${row.code.trim()}.`)); continue; }

    const oldName = product.productName;
    const base = { row, productId: product.productId, oldName, newName, changes: [] as NameCopy[], kept: [] as NameCopy[] };
    if (normalizeName(oldName) === newName) { results.push({ ...base, status: "noop", reason: "Name is already correct." }); continue; }

    const owner = snapshot.products.find((p) => p.productId !== product.productId && normalizeName(p.productName) === newName);
    if (owner) {
      results.push({ ...base, status: "blocked", reason: `${owner.productCode} already has this name. Merge duplicates with product replacement instead.` });
      continue;
    }
    const claimedBy = claimedNames.get(newName);
    if (claimedBy) { results.push({ ...base, status: "blocked", reason: `Another row (${claimedBy}) already renames a product to this name.` }); continue; }
    if (product.onHand > 0 && !row.confirmStock) {
      results.push({ ...base, status: "needs_stock_confirm", reason: `${product.onHand} on hand. Confirm to rename; stock is not changed.` });
      continue;
    }

    claimedNames.set(newName, product.productCode);
    const oldKey = normalizeName(oldName);
    const oldNameIsUnique = snapshot.products.filter((p) => normalizeName(p.productName) === oldKey).length === 1;
    cellEdits.push({ sheet: "Products", rowNumber: product.rowNumber, column: "C", oldValue: oldName, newValue: newName });
    for (const copy of snapshot.copies) {
      if (!belongsTo(copy, product, oldNameIsUnique)) continue;
      if (normalizeName(copy.value) !== oldKey) { base.kept.push(copy); continue; }
      base.changes.push(copy);
      if (copy.kind === "salesOrderItem") {
        const items = soEdits.get(copy.documentId) ?? new Map<string, SalesOrderItemEdit>();
        const item = items.get(copy.itemId ?? "") ?? { itemId: copy.itemId ?? "" };
        if (copy.column === "ProductNameSnapshot") item.productNameSnapshot = newName; else item.description = newName;
        items.set(item.itemId, item);
        soEdits.set(copy.documentId, items);
      } else if (copy.kind === "proformaItem") {
        const edit = pfEdits.get(copy.documentId) ?? { proformaId: copy.documentId, lines: [] };
        edit.lines.push({ salesOrderItemId: copy.itemId ?? "", oldName: copy.value, newName });
        pfEdits.set(copy.documentId, edit);
      } else {
        cellEdits.push({ sheet: copy.sheet, rowNumber: copy.rowNumber, column: copy.column, oldValue: copy.value, newValue: newName });
      }
    }
    results.push({ ...base, status: "ok", reason: "" });
  }

  const salesOrderEdits: SalesOrderRenameEdit[] = [...soEdits].map(([salesOrderId, items]) => ({
    salesOrderId, expectedVersion: snapshot.salesOrderVersions[salesOrderId] ?? 0, items: [...items.values()],
  }));
  return { rows: results, cellEdits, salesOrderEdits, proformaEdits: [...pfEdits.values()] };
}
