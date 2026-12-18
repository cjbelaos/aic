import { getDeliverySalesOrderLinks } from "@/lib/deliverySheets";
import { orderCategoryMap } from "@/lib/salesOrders/domain";
import { readSalesOrderListSnapshot } from "@/lib/salesOrders/repository";

/** The maps `categoryForInvoice` needs, so every caller categorizes invoices as the register does. */
export async function readInvoiceCategoryLookup(includeDeliveryLinks: boolean): Promise<{ categories: Map<string, string>; deliveryLinks: Map<number, string> }> {
  const [snapshot, deliveryLinks] = await Promise.all([
    readSalesOrderListSnapshot(),
    includeDeliveryLinks ? getDeliverySalesOrderLinks() : Promise.resolve(new Map<number, string>()),
  ]);
  return { categories: orderCategoryMap(snapshot.items), deliveryLinks };
}
