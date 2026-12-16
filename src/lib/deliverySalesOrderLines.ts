// Line rules for a Delivery Release linked to a Sales Order.
//
// A line with a salesOrderItemId must match an active PRODUCT line on the order
// and stay within its remaining quantity. A line without one is an extra item
// not on the order (no BOM yet): always allowed. Such lines never post Sales Order fulfilment (deliverySalesOrderIntegration
// skips lines without a salesOrderItemId).

export interface OrderLineForDelivery {
  salesOrderItemId: string;
  lineType: string;
  lineStatus: string;
  productId: string;
  quantity: number | null;
  fulfilledQty: number;
  cancelledQty: number;
}

export interface DeliveryLineForOrder {
  salesOrderItemId?: string;
  productId?: string;
  productCode?: string;
  description?: string;
  quantity: number;
}

/**
 * Links each hand-entered line whose product is an active PRODUCT line on the
 * order to that line, so it posts fulfilment instead of passing as a service
 * part. Lines already linked, or with no matching order line, are unchanged.
 */
export function linkOrderProductLines<T extends DeliveryLineForOrder>(lines: T[], orderLines: OrderLineForDelivery[]): T[] {
  return lines.map((item) => {
    if (item.salesOrderItemId || !item.productId) return item;
    const match = orderLines.find((line) => line.lineType === "PRODUCT" && line.lineStatus === "ACTIVE" && line.productId === item.productId);
    return match ? { ...item, salesOrderItemId: match.salesOrderItemId } : item;
  });
}

export interface FulfillmentForDelivery {
  fulfillmentId: string;
  salesOrderItemId: string;
  fulfillmentType: string;
  sourceDocumentType: string;
  sourceDocumentId: string;
  sourceLineId: string;
  quantity: number;
  reversesFulfillmentId: string;
  status: string;
}

export interface PostedDeliveryLine {
  salesOrderItemId: string;
  /** Net of reversals; always > 0. */
  quantity: number;
}

/** What each line of this DR has already counted toward the order, keyed by deliveryReceiptItemId. */
export function postedDeliveryLines(fulfillments: FulfillmentForDelivery[], drNumber: number): Map<string, PostedDeliveryLine> {
  const posted = new Map<string, PostedDeliveryLine>();
  for (const source of fulfillments) {
    if (source.status !== "POSTED" || source.fulfillmentType !== "DELIVERY" || source.sourceDocumentType !== "DELIVERY_RECEIPT" || source.sourceDocumentId !== String(drNumber)) continue;
    const reversed = fulfillments
      .filter((entry) => entry.status === "POSTED" && entry.fulfillmentType === "REVERSAL" && entry.reversesFulfillmentId === source.fulfillmentId)
      .reduce((sum, entry) => sum + entry.quantity, 0);
    const net = Number((source.quantity - reversed).toFixed(2));
    if (net <= 0) continue;
    const prior = posted.get(source.sourceLineId);
    posted.set(source.sourceLineId, { salesOrderItemId: source.salesOrderItemId, quantity: (prior?.quantity ?? 0) + net });
  }
  return posted;
}

/** Order lines with this DR's own posted quantity given back, so its unchanged lines still fit when it is edited. */
export function withoutOwnFulfillment<T extends OrderLineForDelivery>(orderLines: T[], posted: Map<string, PostedDeliveryLine>): T[] {
  const own = new Map<string, number>();
  for (const line of posted.values()) own.set(line.salesOrderItemId, (own.get(line.salesOrderItemId) ?? 0) + line.quantity);
  return orderLines.map((line) => (own.has(line.salesOrderItemId) ? { ...line, fulfilledQty: line.fulfilledQty - (own.get(line.salesOrderItemId) ?? 0) } : line));
}

/**
 * Lines that already counted toward the order are fixed: an edit may not
 * remove them or change their quantity or Sales Order line. Returns a message
 * naming each such line, or null.
 */
export function postedLineEditError(
  lines: (DeliveryLineForOrder & { deliveryReceiptItemId?: string })[],
  storedLines: (DeliveryLineForOrder & { deliveryReceiptItemId?: string })[],
  posted: Map<string, PostedDeliveryLine>,
  salesOrderNo: string,
): string | null {
  const problems: string[] = [];
  storedLines.forEach((stored, index) => {
    const entry = stored.deliveryReceiptItemId ? posted.get(stored.deliveryReceiptItemId) : undefined;
    if (!entry) return;
    const editedIndex = lines.findIndex((line) => line.deliveryReceiptItemId === stored.deliveryReceiptItemId);
    const edited = lines[editedIndex];
    if (!edited) problems.push(`${lineLabel(stored, index + 1)} (removed; ${entry.quantity} already delivered)`);
    else if (edited.salesOrderItemId !== entry.salesOrderItemId || edited.quantity !== entry.quantity) {
      problems.push(`${lineLabel(edited, editedIndex + 1)} (changed; ${entry.quantity} already delivered)`);
    }
  });
  return problems.length
    ? `These lines already counted toward Sales Order ${salesOrderNo} and can't be changed or removed:\n${problems.map((l) => `• ${l}`).join("\n")}\nPut them back as they were, or delete this DR and create a new one.`
    : null;
}

/** Quantity of an order line still to be delivered. */
export function remainingQty(line: Pick<OrderLineForDelivery, "quantity" | "fulfilledQty" | "cancelledQty">): number {
  return Math.max(0, Number(((line.quantity ?? 0) - line.fulfilledQty - line.cancelledQty).toFixed(2)));
}

/** A line a DR can be filled with: an active product with something left. */
export function isDeliverableProductLine(line: Pick<OrderLineForDelivery, "lineType" | "lineStatus" | "quantity" | "fulfilledQty" | "cancelledQty">): boolean {
  return line.lineType === "PRODUCT" && line.lineStatus === "ACTIVE" && remainingQty(line) > 0;
}

/** DR statuses that have not counted toward the order yet. */
const UNFINISHED_DR_LABELS: Record<string, string> = { draft: "draft", pending_approval: "waiting for approval" };

/**
 * What to tell the user when a Sales Order fills a DR: why nothing was filled,
 * which services were left out, and which unfinished DRs already hold a
 * filled-in line. Advisory only.
 */
export function deliveryPrefillNotes(
  salesOrderId: string,
  orderLines: (OrderLineForDelivery & { description?: string; unitSnapshot?: string })[],
  receipts: { drNumber: number; status: string; date?: string; preparedBy?: string; salesOrderId?: string; items: { salesOrderItemId?: string; quantity: number }[] }[],
  currentDrNumber?: number,
): { emptyReason: string; skippedServices: string[]; heldWarnings: string[] } {
  const name = (line: { description?: string }) => String(line.description ?? "").split("\n")[0].trim() || "Unnamed item";
  const deliverable = orderLines.filter(isDeliverableProductLine);
  const emptyReason = deliverable.length
    ? ""
    : orderLines.some((line) => line.lineType === "PRODUCT" && line.lineStatus === "ACTIVE")
      ? "Nothing to add: all products on this order are delivered."
      : "Nothing to add: this order has no products.";
  const skippedServices = orderLines
    .filter((line) => line.lineType === "SERVICE" && line.lineStatus === "ACTIVE" && remainingQty(line) > 0)
    .map((line) => `${name(line)}, ${remainingQty(line)} ${line.unitSnapshot ?? ""}`.trim());
  const heldWarnings = receipts
    .filter((dr) => dr.salesOrderId === salesOrderId && dr.drNumber !== currentDrNumber && UNFINISHED_DR_LABELS[dr.status])
    .flatMap((dr) => deliverable.flatMap((line) => {
      const quantity = dr.items
        .filter((item) => item.salesOrderItemId === line.salesOrderItemId)
        .reduce((sum, item) => sum + item.quantity, 0);
      // Unnumbered drafts are found by date and preparer.
      const label = dr.drNumber > 0
        ? `DR ${dr.drNumber} (${UNFINISHED_DR_LABELS[dr.status]})`
        : `The unnumbered DR dated ${dr.date} by ${dr.preparedBy} (${UNFINISHED_DR_LABELS[dr.status]})`;
      return quantity > 0
        ? [`${label} already has ${quantity} ${line.unitSnapshot ?? ""} of ${name(line)}.`]
        : [];
    }));
  return { emptyReason, skippedServices, heldWarnings };
}

function lineLabel(item: DeliveryLineForOrder, n: number): string {
  const name = String(item.description ?? "").split("\n")[0].trim() || item.productCode || "Unnamed item";
  return `Line ${n}: ${name}`;
}

/** Every rule violation as one user-facing message naming each line, or null when every line is valid. */
export function salesOrderDeliveryLineError(
  lines: DeliveryLineForOrder[],
  orderLines: OrderLineForDelivery[],
  salesOrderNo = "",
): string | null {
  const order = salesOrderNo ? `Sales Order ${salesOrderNo}` : "the selected Sales Order";
  const byId = new Map(orderLines.map((line) => [line.salesOrderItemId, line]));
  const notOnOrder: string[] = [];
  const overQuantity: string[] = [];
  const mismatched: string[] = [];

  for (const [index, item] of lines.entries()) {
    const label = lineLabel(item, index + 1);
    if (!item.salesOrderItemId) continue;
    const source = byId.get(item.salesOrderItemId);
    if (!source || source.lineType !== "PRODUCT" || source.lineStatus !== "ACTIVE") {
      notOnOrder.push(`${label} (no longer an active line on the order)`);
      continue;
    }
    if (source.productId && item.productId && source.productId !== item.productId) {
      mismatched.push(label);
      continue;
    }
    const remaining = Math.max(0, (source.quantity ?? 0) - source.fulfilledQty - source.cancelledQty);
    if (!(item.quantity > 0) || item.quantity > remaining) {
      overQuantity.push(`${label} (qty ${item.quantity}, only ${remaining} left to deliver)`);
    }
  }

  const sections: string[] = [];
  if (notOnOrder.length) {
    sections.push(
      `These items are not on ${order}:\n${notOnOrder.map((l) => `• ${l}`).join("\n")}\nRemove these lines, or add them to the Sales Order first.`,
    );
  }
  if (mismatched.length) {
    sections.push(`These lines don't match their Sales Order line:\n${mismatched.map((l) => `• ${l}`).join("\n")}\nRemove them and add them again.`);
  }
  if (overQuantity.length) {
    sections.push(`These quantities are more than what's left on ${order}:\n${overQuantity.map((l) => `• ${l}`).join("\n")}`);
  }
  return sections.length ? sections.join("\n\n") : null;
}
