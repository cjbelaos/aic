import { getCompanies } from "@/lib/companySheets";
import { getProductCategories, getProductUnits } from "@/lib/productReferenceSheets";
import { getProductsOnly } from "@/lib/productSheets";
import { getUsers } from "@/lib/userSheets";
import { isOfferableDr } from "@/lib/inventory/domain";
import { inventoryRoute } from "@/lib/inventory/http";
import { toReleaseViews } from "@/lib/inventory/releaseReport";
import { createRelease, listReleaseDrs } from "@/lib/inventory/releaseService";
import { listReleases } from "@/lib/inventory/releaseSheets";
import { listMovements } from "@/lib/inventory/sheets";

/** The releases plus everything the list and the new-release form need to name them. */
export async function GET() {
  return inventoryRoute(async ({ level }) => {
    const [releases, movements, products, categories, units, users, companies, drs] = await Promise.all([
      listReleases(),
      listMovements(),
      getProductsOnly(),
      getProductCategories(),
      getProductUnits(),
      getUsers(),
      getCompanies(),
      listReleaseDrs(),
    ]);
    const unitById = new Map(units.map((u) => [u.unitId, u.unitCode]));
    const trackedCategories = new Set(categories.filter((c) => c.trackInventory === true).map((c) => c.productCategoryId));
    return {
      level,
      releases: toReleaseViews(releases, movements),
      products: products.map((p) => ({ productId: p.productId, productCode: p.productCode, productName: p.productName, unit: unitById.get(p.unitId) ?? "" })),
      trackedProductIds: products.filter((p) => p.status === "active" && trackedCategories.has(p.productCategoryId)).map((p) => p.productId),
      // Names only: user records hold contact details this page has no use for.
      technicians: users.map((u) => ({ userId: u.userId, fullName: u.fullName })),
      companies: companies.map((c) => ({ companyId: c.companyId, companyName: c.companyName, customer: (c.companyType === "Customer" || c.companyType === "Both") && c.status === "active" })),
      drs: drs.filter((dr) => isOfferableDr(dr.status)),
    };
  });
}

export async function POST(request: Request) {
  const body = (await request.json()) as {
    date?: string;
    warehouseId?: string;
    technicianUserId?: string;
    purpose?: string;
    companyId?: string;
    drNumber?: number | string | null;
    note?: string;
    items?: { productId: string; qty: number }[];
  };
  return inventoryRoute(async ({ actor }) => createRelease({
    date: String(body.date ?? ""),
    warehouseId: String(body.warehouseId ?? ""),
    technicianUserId: String(body.technicianUserId ?? ""),
    purpose: String(body.purpose ?? ""),
    companyId: String(body.companyId ?? ""),
    drNumber: String(body.drNumber ?? "").trim() ? Number(body.drNumber) : null,
    note: String(body.note ?? ""),
    items: (body.items ?? []).map((i) => ({ productId: String(i.productId ?? ""), qty: Number(i.qty) })),
  }, actor), 201);
}
