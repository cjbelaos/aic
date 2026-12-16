// Sales-Order-linked Delivery Release lines — focused tests.
//
// A DR linked to a Sales Order delivers that order's product lines. When the
// order includes an active SERVICE line, parts used to perform the service may
// ride on the same DR without a Sales Order line (they never count as fulfilment).

import assert from "node:assert/strict";
import { deliveryPrefillNotes, isDeliverableProductLine, linkOrderProductLines, remainingQty, postedDeliveryLines, postedLineEditError, salesOrderDeliveryLineError, withoutOwnFulfillment, type DeliveryLineForOrder, type FulfillmentForDelivery, type OrderLineForDelivery } from "../../src/lib/deliverySalesOrderLines.ts";

const product = (id: string, over: Partial<OrderLineForDelivery> = {}): OrderLineForDelivery => ({
  salesOrderItemId: id, lineType: "PRODUCT", lineStatus: "ACTIVE", productId: `P-${id}`,
  quantity: 5, fulfilledQty: 1, cancelledQty: 1, ...over,
});
const service = (id: string, lineStatus = "ACTIVE"): OrderLineForDelivery => ({
  salesOrderItemId: id, lineType: "SERVICE", lineStatus, productId: "", quantity: 1, fulfilledQty: 0, cancelledQty: 0,
});
const part = { productId: "PART-1", productCode: "TOP-STRAINER", quantity: 1 };

// ── Sales Order product lines (unchanged rules) ──
assert.equal(salesOrderDeliveryLineError([{ salesOrderItemId: "a", productId: "P-a", quantity: 3 }], [product("a")]), null);
assert.match(salesOrderDeliveryLineError([{ salesOrderItemId: "a", productId: "P-a", quantity: 4 }], [product("a")]) ?? "", /more than what's left[\s\S]*Line 1: .*only 3 left/);
assert.match(salesOrderDeliveryLineError([{ salesOrderItemId: "a", productId: "P-a", quantity: 0 }], [product("a")]) ?? "", /more than what's left/);
assert.match(salesOrderDeliveryLineError([{ salesOrderItemId: "a", productId: "OTHER", quantity: 1 }], [product("a")]) ?? "", /don't match[\s\S]*Line 1/);
assert.match(salesOrderDeliveryLineError([{ salesOrderItemId: "a", productId: "P-a", quantity: 1 }], [product("a", { lineStatus: "INACTIVE" })]) ?? "", /Line 1: .*no longer an active line/);
assert.match(salesOrderDeliveryLineError([{ salesOrderItemId: "s", quantity: 1 }], [service("s")]) ?? "", /not on the selected Sales Order/);
assert.match(salesOrderDeliveryLineError([{ salesOrderItemId: "missing", quantity: 1 }], [product("a")]) ?? "", /not on the selected Sales Order/);

// ── Parts without a Sales Order line ──
// Extra items not on the order are allowed (no BOM yet), even on a product-only order.
assert.equal(salesOrderDeliveryLineError([part], [product("a")]), null);
// AIC-SO-2026-1460 shape: unlinked extra items pass; only the linked line is validated.
{
  const lines = [
    { productId: "PROD-000071", description: "BLOODLINES - SURGITECH", quantity: 6 },
    { salesOrderItemId: "gone", productId: "P-x", description: "REMOVED LINE", quantity: 1 },
    { salesOrderItemId: "a", productId: "P-a", description: "DIALYZER COUPLING", quantity: 3 },
  ];
  const message = salesOrderDeliveryLineError(lines, [product("a")], "AIC-SO-2026-1460") ?? "";
  assert.match(message, /not on Sales Order AIC-SO-2026-1460/);
  assert.match(message, /Line 2: REMOVED LINE/);
  assert.doesNotMatch(message, /Line 1|Line 3/);
}
// AIC-SO-2026-1470 shape: removed product line + two active service lines → parts allowed.
assert.equal(salesOrderDeliveryLineError(
  [part, { ...part, productCode: "RISER-TUBE" }],
  [product("old", { lineStatus: "INACTIVE" }), service("s1"), service("s2")],
), null);
// Only inactive service lines → not a service order any more.
assert.equal(salesOrderDeliveryLineError([part], [service("s1", "INACTIVE")]), null);
// Mixed DR on a service order: linked product line still fully validated, parts allowed.
assert.equal(salesOrderDeliveryLineError([{ salesOrderItemId: "a", productId: "P-a", quantity: 2 }, part], [product("a"), service("s1")]), null);
assert.match(salesOrderDeliveryLineError([part, { salesOrderItemId: "a", productId: "P-a", quantity: 9 }], [product("a"), service("s1")]) ?? "", /Line 2: .*only 3 left/);

// ── Hand-entered lines for an ordered product are linked (DR #4098 shape) ──
{
  const order = [product("a"), service("s1")];
  const linked = linkOrderProductLines<DeliveryLineForOrder>([part, { productId: "P-a", quantity: 5 }, { salesOrderItemId: "a", productId: "P-a", quantity: 1 }], order);
  assert.equal(linked[0].salesOrderItemId, undefined); // service part stays a part
  assert.equal(linked[1].salesOrderItemId, "a"); // ordered product is linked
  assert.equal(linked[2].salesOrderItemId, "a"); // already linked: unchanged
  // Inactive order lines are never linked.
  assert.equal(linkOrderProductLines<DeliveryLineForOrder>([{ productId: "P-a", quantity: 1 }], [product("a", { lineStatus: "INACTIVE" })])[0].salesOrderItemId, undefined);
  // Once linked, the remaining-quantity rule applies (5 ordered, 2 already delivered or cancelled).
  assert.match(salesOrderDeliveryLineError(linkOrderProductLines<DeliveryLineForOrder>([{ productId: "P-a", quantity: 5 }], order), order) ?? "", /only 3 left/);
}

// ── Editing a DR that already counted toward the order ──
{
  const fulfil = (id: string, line: string, qty: number, over: Partial<FulfillmentForDelivery> = {}): FulfillmentForDelivery => ({
    fulfillmentId: id, salesOrderItemId: "a", fulfillmentType: "DELIVERY", sourceDocumentType: "DELIVERY_RECEIPT",
    sourceDocumentId: "4098", sourceLineId: line, quantity: qty, reversesFulfillmentId: "", status: "POSTED", ...over,
  });
  const ledger = [
    fulfil("f1", "dr-line-1", 2),
    fulfil("f2", "dr-line-2", 1),
    fulfil("r2", "dr-line-2", 1, { fulfillmentType: "REVERSAL", reversesFulfillmentId: "f2" }), // fully reversed
    fulfil("f3", "other-line", 9, { sourceDocumentId: "4000" }), // another DR
  ];
  const posted = postedDeliveryLines(ledger, 4098);
  assert.deepEqual([...posted.entries()], [["dr-line-1", { salesOrderItemId: "a", quantity: 2 }]]);

  // 5 ordered, 1 cancelled, 3 fulfilled of which 2 by this DR.
  const order = [product("a", { fulfilledQty: 3 })];
  assert.equal(withoutOwnFulfillment(order, posted)[0].fulfilledQty, 1);

  const stored = [{ deliveryReceiptItemId: "dr-line-1", salesOrderItemId: "a", productId: "P-a", description: "DIALYZER COUPLING", quantity: 2 }];
  // Unchanged line: allowed, and still fits once its own quantity is given back.
  assert.equal(postedLineEditError(stored, stored, posted, "SO-1"), null);
  assert.equal(salesOrderDeliveryLineError(stored, withoutOwnFulfillment(order, posted)), null);
  // Without giving it back, the same unchanged line would wrongly look over the remaining quantity.
  assert.match(salesOrderDeliveryLineError([{ ...stored[0], quantity: 2 }], order) ?? "", /only 1 left/);
  // Changed quantity, unlinked, or removed: refused, by name.
  assert.match(postedLineEditError([{ ...stored[0], quantity: 3 }], stored, posted, "SO-1") ?? "", /Line 1: DIALYZER COUPLING \(changed; 2 already delivered\)/);
  assert.match(postedLineEditError([{ ...stored[0], salesOrderItemId: undefined }], stored, posted, "SO-1") ?? "", /changed/);
  assert.match(postedLineEditError([], stored, posted, "SO-1") ?? "", /Line 1: DIALYZER COUPLING \(removed; 2 already delivered\)/);
  // Lines with nothing posted can be edited freely.
  assert.equal(postedLineEditError([], [{ deliveryReceiptItemId: "dr-line-2", quantity: 1 }], posted, "SO-1"), null);
}

// ── Notes shown when a Sales Order fills a DR ──
assert.equal(remainingQty(product("a", { quantity: 0.3, fulfilledQty: 0.1, cancelledQty: 0.2 })), 0);
assert.equal(isDeliverableProductLine(product("a")), true);
assert.equal(isDeliverableProductLine(product("a", { fulfilledQty: 5, cancelledQty: 0 })), false);
assert.equal(isDeliverableProductLine(service("s")), false);
{
  const line = (id: string, over: Partial<OrderLineForDelivery> = {}) => ({ ...product(id, over), description: `ITEM ${id}\nsecond row`, unitSnapshot: "SK" });
  const svc = { ...service("s"), description: "INSTALLATION", unitSnapshot: "ST" };
  const done = line("a", { fulfilledQty: 5, cancelledQty: 0 });
  const dr = (drNumber: number, status: string, salesOrderId = "SO-1") => ({ drNumber, status, salesOrderId, date: "2026-12-14", preparedBy: "Ana", items: [{ salesOrderItemId: "b", quantity: 4 }] });

  const empty = deliveryPrefillNotes("SO-1", [done, svc], []);
  assert.equal(empty.emptyReason, "Nothing to add: all products on this order are delivered.");
  assert.deepEqual(empty.skippedServices, ["INSTALLATION, 1 ST"]);
  assert.equal(deliveryPrefillNotes("SO-1", [svc], []).emptyReason, "Nothing to add: this order has no products.");

  const held = deliveryPrefillNotes("SO-1", [line("b")], [dr(1234, "draft"), dr(-2, "pending_approval"), dr(5, "created"), dr(6, "rejected"), dr(7, "draft", "SO-2")]);
  assert.equal(held.emptyReason, "");
  assert.deepEqual(held.heldWarnings, ["DR 1234 (draft) already has 4 SK of ITEM b.", "The unnumbered DR dated 2026-12-14 by Ana (waiting for approval) already has 4 SK of ITEM b."]);
  // The DR being edited never warns about itself; delivered lines never warn.
  assert.deepEqual(deliveryPrefillNotes("SO-1", [line("b")], [dr(1234, "draft")], 1234).heldWarnings, []);
  assert.deepEqual(deliveryPrefillNotes("SO-1", [done], [{ drNumber: 1, status: "draft", salesOrderId: "SO-1", items: [{ salesOrderItemId: "a", quantity: 1 }] }]).heldWarnings, []);
}

console.log("sales-order-lines tests passed.");
