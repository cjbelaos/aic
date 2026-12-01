import assert from "node:assert/strict";
import { applyProformaLineRenames, parseRenameInput, planRename, rowsHeldBack, rowsFromRequest } from "../../src/lib/productRename/classify.ts";
import { RenameInputError } from "../../src/lib/productRename/types.ts";
import type { NameCopy, RenameProduct, RenameRequestRow, RenameSnapshot } from "../../src/lib/productRename/types.ts";

const OLD = "SEMI AUTOMATED VALVE";

const product = (over: Partial<RenameProduct> & Pick<RenameProduct, "productId" | "productCode" | "productName">): RenameProduct => ({
  status: "active", rowNumber: 2, onHand: 0, ...over,
});
const copy = (over: Partial<NameCopy> & Pick<NameCopy, "kind" | "sheet" | "column">): NameCopy => ({
  rowNumber: 0, productId: "P-1", productCode: "VALVE-A", value: OLD, documentId: "D-1", documentNo: "D-1", ...over,
});
const row = (code: string, newName: string, over: Partial<RenameRequestRow> = {}): RenameRequestRow => ({ line: 1, code, newName, confirmStock: false, ...over });

const snapshot = (): RenameSnapshot => ({
  products: [
    product({ productId: "P-1", productCode: "VALVE-A", productName: OLD, rowNumber: 2 }),
    product({ productId: "P-2", productCode: "VALVE-B", productName: "SEMI AUTO VALVE", rowNumber: 3 }),
    product({ productId: "P-3", productCode: "STOCK-C", productName: "STOCKED ITEM", rowNumber: 4, onHand: 5 }),
  ],
  copies: [
    copy({ kind: "purchaseRequestItem", sheet: "PurchaseRequestItems", column: "F", rowNumber: 5, documentNo: "AIC-PR-1" }),
    copy({ kind: "deliveryItem", sheet: "DeliveryReceiptItems", column: "E", rowNumber: 6, documentNo: "DR 10" }),
    copy({ kind: "deliveryItem", sheet: "DeliveryReceiptItems", column: "E", rowNumber: 7, value: "custom text", documentNo: "DR 11" }),
    copy({ kind: "quotationDetail", sheet: "QuotationDetails", column: "D", rowNumber: 8, value: "semi automated valve", documentNo: "Q-1" }),
    copy({ kind: "purchaseOrderItem", sheet: "PurchaseOrderItems", column: "E", rowNumber: 9, documentNo: "PO-1" }),
    copy({ kind: "salesOrderItem", sheet: "SalesOrderItems", column: "ProductNameSnapshot", documentId: "SO-1", documentNo: "AIC-SO-1", itemId: "SOI-1" }),
    copy({ kind: "salesOrderItem", sheet: "SalesOrderItems", column: "Description", documentId: "SO-1", documentNo: "AIC-SO-1", itemId: "SOI-1" }),
    copy({ kind: "proformaItem", sheet: "ProformaInvoices", column: "productName", documentId: "PF-1", documentNo: "PFI-1", itemId: "SOI-1" }),
    copy({ kind: "proformaItem", sheet: "ProformaInvoices", column: "productName", documentId: "PF-2", documentNo: "PFI-2", itemId: "SOI-9", value: "custom proforma text" }),
    copy({ kind: "deliveryItem", sheet: "DeliveryReceiptItems", column: "E", rowNumber: 12, productId: "P-2", productCode: "VALVE-B", value: "SEMI AUTO VALVE", documentNo: "DR 12" }),
  ],
  salesOrderVersions: { "SO-1": 4 },
});

// ── parseRenameInput ────────────────────────────────────────
{
  const [parsed] = parseRenameInput("VALVE-A, SEMI AUTO VALVE, 220V");
  assert.equal(parsed.code, "VALVE-A", "parseRenameInput keeps commas inside the new name: code");
  assert.equal(parsed.newName, "SEMI AUTO VALVE, 220V", "parseRenameInput keeps commas inside the new name: name");
  assert.equal(parsed.confirmStock, false);
}
{
  const parsed = parseRenameInput("Product Code\tNew Name\n\nVALVE-A\tSEMI AUTO VALVE 220V\r\n   \nVALVE-B\tOTHER, NAME\n");
  assert.deepEqual(parsed.map((r) => [r.line, r.code, r.newName]), [[3, "VALVE-A", "SEMI AUTO VALVE 220V"], [5, "VALVE-B", "OTHER, NAME"]], "parseRenameInput accepts tab-separated paste and skips header and blank lines");
}
assert.deepEqual(parseRenameInput("code,new name\nVALVE-A,X").map((r) => r.code), ["VALVE-A"], "header row with comma is skipped");
assert.equal(parseRenameInput("JUSTACODE")[0].newName, "", "a line with no separator gets an empty new name (blocked later, not thrown)");

// ── planRename ──────────────────────────────────────────────
{
  const plan = planRename(snapshot(), [row("valve-a", "semi auto valve 220v")]);
  const [r] = plan.rows;
  assert.equal(r.status, "ok", "ok row uppercases the new name");
  assert.equal(r.newName, "SEMI AUTO VALVE 220V");
  assert.equal(r.oldName, OLD);
  assert.equal(r.productId, "P-1");
  // PR, DR(1), quotation(case-insensitive), PO, SO x2, proforma(1)
  assert.equal(r.changes.length, 7, "every matching copy is a change (incl. case-insensitive quotation)");
  assert.deepEqual(r.kept.map((c) => c.value).sort(), ["custom proforma text", "custom text"], "copies that differ from the old name are kept, not changed");
  assert.ok(!plan.cellEdits.some((e) => e.rowNumber === 7), "kept DR line has no edit");
  assert.ok(!plan.cellEdits.some((e) => e.rowNumber === 12), "another product's DR line is untouched");
  assert.deepEqual(plan.cellEdits[0], { sheet: "Products", rowNumber: 2, column: "C", oldValue: OLD, newValue: "SEMI AUTO VALVE 220V" }, "Products row is edited first, column C");
  assert.deepEqual(
    plan.cellEdits.slice(1).map((e) => `${e.sheet}!${e.column}${e.rowNumber}`).sort(),
    ["DeliveryReceiptItems!E6", "PurchaseOrderItems!E9", "PurchaseRequestItems!F5", "QuotationDetails!D8"],
    "cellEdits cover non-Sales-Order, non-proforma copies",
  );
  assert.equal(plan.salesOrderEdits.length, 1);
  assert.deepEqual(plan.salesOrderEdits[0], {
    salesOrderId: "SO-1", expectedVersion: 4,
    items: [{ itemId: "SOI-1", productNameSnapshot: "SEMI AUTO VALVE 220V", description: "SEMI AUTO VALVE 220V" }],
  }, "salesOrderEdits group items by order with expectedVersion from the snapshot");
  assert.deepEqual(plan.proformaEdits, [{ proformaId: "PF-1", lines: [{ salesOrderItemId: "SOI-1", oldName: OLD, newName: "SEMI AUTO VALVE 220V" }] }], "proforma lines equal to the old name become proformaEdits; custom ones are kept");
  assert.ok(r.kept.some((c) => c.documentId === "PF-2"), "custom proforma line is kept");
}
{
  const [r] = planRename(snapshot(), [row("VALVE-A", "semi auto valve")]).rows;
  assert.equal(r.status, "blocked", "new name equal to another product is blocked");
  assert.match(r.reason, /VALVE-B/);
}
{
  const plan = planRename(snapshot(), [row("VALVE-A", "  semi   automated valve ")]);
  assert.equal(plan.rows[0].status, "noop", "same name differing only by case/spacing is noop");
  assert.equal(plan.cellEdits.length, 0, "a noop row produces no edits");
}
{
  const plan = planRename(snapshot(), [row("NOPE", "X"), row("VALVE-A", ""), row("", "Y"), row("VALVE-A", "NAME ONE", { line: 4 }), row("valve-a", "NAME TWO", { line: 5 })]);
  assert.deepEqual(plan.rows.map((r) => r.status), ["blocked", "blocked", "blocked", "ok", "blocked"], "unknown code, empty name, empty code and duplicate code are blocked per row without throwing; the second duplicate is the blocked one");
  assert.match(plan.rows[4].reason, /more than once/i);
  assert.equal(plan.cellEdits.filter((e) => e.sheet === "Products").length, 1, "blocked rows produce no edits");
}
{
  const blocked = planRename(snapshot(), [row("STOCK-C", "STOCKED ITEM NEW")]);
  assert.equal(blocked.rows[0].status, "needs_stock_confirm", "product with stock needs confirmation");
  assert.equal(blocked.cellEdits.length, 0);
  const confirmed = planRename(snapshot(), [row("STOCK-C", "STOCKED ITEM NEW", { confirmStock: true })]);
  assert.equal(confirmed.rows[0].status, "ok", "confirmStock lets a stocked product through");
}
{
  const plan = planRename(snapshot(), [row("VALVE-A", "NAME ONE"), row("VALVE-B", "name one")]);
  assert.deepEqual(plan.rows.map((r) => r.status), ["ok", "blocked"], "two rows claiming the same new name: second is blocked");
}
{
  // Swap-safety: renaming VALVE-B into VALVE-A's old name while VALVE-A is renamed away in the same batch is still blocked (kept simple and predictable).
  const [, second] = planRename(snapshot(), [row("VALVE-A", "NAME ONE"), row("VALVE-B", OLD)]).rows;
  assert.equal(second.status, "blocked");
}
{
  // Second run on already-renamed data is all noop (idempotent).
  const first = planRename(snapshot(), [row("VALVE-A", "NEW NAME")]);
  const renamed = snapshot();
  renamed.products[0].productName = "NEW NAME";
  for (const c of renamed.copies) if (c.productId === "P-1" && c.value.toUpperCase() === OLD) c.value = "NEW NAME";
  const second = planRename(renamed, [row("VALVE-A", "NEW NAME")]);
  assert.equal(first.rows[0].status, "ok");
  assert.equal(second.rows[0].status, "noop", "second run on renamed data is all noop");
  assert.equal(second.cellEdits.length + second.salesOrderEdits.length + second.proformaEdits.length, 0);
}
{
  // Proforma line with no resolvable product: matches only when exactly one product has that old name.
  const snap = snapshot();
  snap.copies.push(copy({ kind: "proformaItem", sheet: "ProformaInvoices", column: "productName", documentId: "PF-3", documentNo: "PFI-3", itemId: "", productId: "", productCode: "" }));
  const plan = planRename(snap, [row("VALVE-A", "NEW NAME")]);
  assert.ok(plan.proformaEdits.some((e) => e.proformaId === "PF-3"), "unlinked proforma line with a unique old name is renamed");
  const dup = snapshot();
  dup.products.push(product({ productId: "P-4", productCode: "VALVE-D", productName: OLD, rowNumber: 5 }));
  dup.copies.push(copy({ kind: "proformaItem", sheet: "ProformaInvoices", column: "productName", documentId: "PF-3", documentNo: "PFI-3", itemId: "", productId: "", productCode: "" }));
  const dupPlan = planRename(dup, [row("VALVE-A", "NEW NAME")]);
  assert.ok(!dupPlan.proformaEdits.some((e) => e.proformaId === "PF-3"), "unlinked proforma line is left alone when two products share the old name");
}

// ── rowsFromRequest ─────────────────────────────────────────
{
  const rows = rowsFromRequest({ text: "VALVE-A,X\nSTOCK-C,Y", confirmStock: ["stock-c"] });
  assert.deepEqual(rows.map((r) => [r.code, r.confirmStock]), [["VALVE-A", false], ["STOCK-C", true]], "confirmStock codes match case-insensitively");
  assert.throws(() => rowsFromRequest({ text: "   \n" }), RenameInputError, "an empty list is rejected");
  assert.throws(() => rowsFromRequest({ text: 42 }), RenameInputError, "non-text input is rejected");
  const many = Array.from({ length: 501 }, (_, i) => `C${i},N${i}`).join("\n");
  assert.throws(() => rowsFromRequest({ text: many }), RenameInputError, "more than 500 rows is rejected");
}

// ── review fixes ────────────────────────────────────────────
{
  // I1: a proforma line with a double space still matches the old name, and a missing line is reported.
  const items = [{ salesOrderItemId: "SOI-1", productName: "SEMI  AUTOMATED VALVE" }, { salesOrderItemId: "SOI-2", productName: "custom" }];
  const { applied, missing } = applyProformaLineRenames(items, [
    { salesOrderItemId: "SOI-1", oldName: OLD, newName: "NEW NAME" },
    { salesOrderItemId: "SOI-2", oldName: OLD, newName: "NEW NAME" },
  ]);
  assert.equal(items[0].productName, "NEW NAME", "proforma match ignores inner whitespace and case");
  assert.equal(items[1].productName, "custom", "custom proforma text is untouched");
  assert.deepEqual(applied.map((l) => l.salesOrderItemId), ["SOI-1"]);
  assert.deepEqual(missing.map((l) => l.salesOrderItemId), ["SOI-2"], "a line that no longer matches is reported as missing, not silently dropped");
}
{
  // I3 + I9: products whose documents failed, or whose cell no longer held the old name, keep their old name.
  const plan = planRename(snapshot(), [row("VALVE-A", "NEW NAME A"), row("VALVE-B", "NEW NAME B")]);
  const ok = plan.rows.filter((r) => r.status === "ok");
  assert.equal(ok.length, 2);
  assert.deepEqual(rowsHeldBack(ok, new Set(), []), [], "nothing failed: nothing held back");
  assert.deepEqual(rowsHeldBack(ok, new Set(["SO-1"]), []).map((r) => r.row.code), ["VALVE-A"], "a failed Sales Order holds back only its products");
  assert.deepEqual(rowsHeldBack(ok, new Set(["PF-1"]), []).map((r) => r.row.code), ["VALVE-A"], "a failed proforma holds back only its products");
  const skippedCell = { sheet: "DeliveryReceiptItems", rowNumber: 12, column: "E", oldValue: "SEMI AUTO VALVE", newValue: "NEW NAME B" };
  assert.deepEqual(rowsHeldBack(ok, new Set(), [skippedCell]).map((r) => r.row.code), ["VALVE-B"], "a cell that no longer held the old name holds back its product");
}

console.log("classify-test ok");
