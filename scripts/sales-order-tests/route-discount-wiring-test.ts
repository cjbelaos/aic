// Regression guard: the Sales Order create/update routes parse the discount but
// once forgot to hand it to the service, so a saved discount silently vanished
// and linked invoices inherited none. The routes need auth and Sheets, so this
// checks the wiring in source instead of calling them.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyOrderDiscounts } from "../../src/lib/salesOrders/discounts.ts";
import { parseUpdateOrderInput } from "../../src/lib/salesOrders/validation.ts";

const uuid = "33333333-3333-4333-8333-333333333333";
const call = (file: string, fn: string): string => {
  const source = readFileSync(file, "utf8");
  const start = source.indexOf(`await ${fn}(`);
  assert.ok(start >= 0, `${file} no longer calls ${fn}`);
  return source.slice(start, source.indexOf("});", start));
};

const create = call("src/app/api/sales-orders/route.ts", "createOrder");
assert.match(create, /discountSettings:\s*input\.discountSettings/, "POST /sales-orders drops the discount");

const update = call("src/app/api/sales-orders/[id]/route.ts", "updateOrder");
assert.match(update, /discountSettings:\s*input\.discountSettings/, "PATCH /sales-orders/[id] drops the discount");
assert.match(update, /discountChangeReason:\s*input\.discountChangeReason/, "PATCH /sales-orders/[id] drops the change reason");

// The parsed overall discount, once forwarded, must reach the lines.
const parsed = parseUpdateOrderInput({
  commandId: uuid, expectedVersion: 1,
  discountSettings: { mode: "OVERALL", type: "PESO", value: 24180, basis: "VAT_INCLUSIVE", scope: "FULL_LINE" },
});
const items = [{ lineStatus: "ACTIVE", priceSource: "MANUAL", quotationLineReference: "Q-1", quantity: 2, unitPrice: 272090,
  taxMode: "VAT_INCLUSIVE", taxRate: 0.12, discountAmount: 0 }] as never[];
applyOrderDiscounts({ discountSettings: parsed.discountSettings }, items);
assert.equal((items[0] as { discountAmount: number }).discountAmount, 24180);
