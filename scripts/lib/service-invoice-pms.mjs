/**
 * Which Service Invoices are PMS, worked out from raw sheet rows for the rename script.
 * The category rules are the app's own, passed in as `rules`.
 */
const text = (value) => String(value ?? "").trim();

function metadataOf(value) {
  try {
    return JSON.parse(String(value || "{}")) ?? {};
  } catch {
    return {}; // legacy plain-text status
  }
}

/** Invoice number → its line descriptions, for PMS invoices only. */
export function pmsLinesByInvoice({ invoiceRows, itemRows, deliveryRows, orderItemRows }, { categoryForInvoice, isPmsCategory, orderCategoryMap }) {
  const categories = orderCategoryMap(orderItemRows.map((row) => ({
    salesOrderId: text(row[1]), orderCategory: text(row[3]), lineStatus: text(row[25]) || "ACTIVE",
  })));
  const deliveryLinks = new Map(deliveryRows.filter((row) => text(row[18])).map((row) => [Number(row[0]), text(row[18])]));
  const result = new Map();
  const seen = new Set();
  for (const row of invoiceRows) {
    const number = text(row[0]);
    if (!number || seen.has(number)) continue; // first row wins, as the app's lookups do
    seen.add(number);
    const { manualCategories } = metadataOf(row[19]);
    const category = categoryForInvoice({
      contractId: text(row[10]) || undefined,
      drNumber: parseInt(text(row[11]), 10) || undefined,
      salesOrderId: text(row[18]) || undefined,
      manualCategories: Array.isArray(manualCategories) ? manualCategories : undefined,
    }, categories, deliveryLinks);
    if (isPmsCategory(category)) result.set(number, itemRows.filter((item) => text(item[0]) === number).map((item) => String(item[1] ?? "")));
  }
  return result;
}
