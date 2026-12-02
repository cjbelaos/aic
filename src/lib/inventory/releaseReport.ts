// Stock release views, filters, totals and export rows.
// Pure: keep free of "@/" imports so the focused tests can compile it.

import type { ReleaseItem, StockMovement, StockRelease } from "./domain.ts";

export interface ReleaseView extends StockRelease {
  items: ReleaseItem[];
  /** Listed as released but no stock line is active: it deducts nothing and should be cancelled. */
  incomplete: boolean;
}

/** Blank text filters mean "any". */
export interface ReleaseFilters {
  from: string;
  to: string;
  technicianUserId: string;
  purpose: string;
  companyId: string;
  warehouseId: string;
  productQuery: string;
  showCancelled: boolean;
}

export interface FilteredRelease {
  release: ReleaseView;
  /** The items matching the item search; all of them without one. */
  matchedItems: ReleaseItem[];
}

export type ProductInfo = { code: string; name: string; unit: string };

export interface ReleaseNames {
  warehouse(id: string): string;
  company(id: string): string;
  product(id: string): ProductInfo;
}

export function releaseStatusLabel(release: ReleaseView): string {
  if (release.status === "cancelled") return "Cancelled";
  return release.incomplete ? "Incomplete, cancel and re-enter" : "Released";
}

export function toReleaseViews(releases: StockRelease[], movements: StockMovement[]): ReleaseView[] {
  const byRelease = new Map<string, StockMovement[]>();
  for (const movement of movements) {
    if (movement.sourceType !== "RELEASE") continue;
    byRelease.set(movement.sourceId, [...(byRelease.get(movement.sourceId) ?? []), movement]);
  }
  return releases
    .map((release): ReleaseView => {
      const all = byRelease.get(release.releaseId) ?? [];
      const lines = release.status === "cancelled" ? all : all.filter((m) => m.status === "active");
      return {
        ...release,
        items: lines.map((m) => ({ productId: m.productId, qty: -m.qty })),
        incomplete: release.status === "released" && lines.length === 0,
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.releaseNo.localeCompare(a.releaseNo));
}

export function filterReleases(views: ReleaseView[], filters: ReleaseFilters, product: (id: string) => ProductInfo): FilteredRelease[] {
  const query = filters.productQuery.trim().toLowerCase();
  const matches = (item: ReleaseItem) => {
    const info = product(item.productId);
    return info.name.toLowerCase().includes(query) || info.code.toLowerCase().includes(query);
  };
  return views
    .filter((v) => (filters.showCancelled || v.status !== "cancelled")
      && (!filters.from || v.date >= filters.from)
      && (!filters.to || v.date <= filters.to)
      && (!filters.technicianUserId || v.technicianUserId === filters.technicianUserId)
      && (!filters.purpose || v.purpose === filters.purpose)
      && (!filters.companyId || v.companyId === filters.companyId)
      && (!filters.warehouseId || v.warehouseId === filters.warehouseId))
    .map((release) => ({ release, matchedItems: query ? release.items.filter(matches) : release.items }))
    .filter((row) => !query || row.matchedItems.length > 0);
}

/** Quantity per product over the listed releases; cancelled ones never count. */
export function releaseTotals(rows: FilteredRelease[]): ReleaseItem[] {
  const totals = new Map<string, number>();
  for (const { release, matchedItems } of rows) {
    if (release.status === "cancelled") continue;
    for (const item of matchedItems) totals.set(item.productId, Math.round(((totals.get(item.productId) ?? 0) + item.qty) * 10000) / 10000);
  }
  return [...totals].map(([productId, qty]) => ({ productId, qty }));
}

/** Both export sheets, header row first. */
export function releaseExportRows(rows: FilteredRelease[], names: ReleaseNames): { releases: (string | number)[][]; totals: (string | number)[][] } {
  const releases: (string | number)[][] = [["Date", "Release No.", "Technician", "Purpose", "Customer", "DR", "Warehouse", "Status", "Product Code", "Product", "Qty", "Unit", "Note"]];
  for (const { release, matchedItems } of rows) {
    for (const item of matchedItems) {
      const info = names.product(item.productId);
      releases.push([
        release.date, release.releaseNo, release.technicianName, release.purpose, names.company(release.companyId),
        release.drNumber ?? "", names.warehouse(release.warehouseId), releaseStatusLabel(release),
        info.code, info.name, item.qty, info.unit, release.note,
      ]);
    }
  }
  const totals: (string | number)[][] = [["Product Code", "Product", "Qty", "Unit"]];
  for (const item of releaseTotals(rows)) {
    const info = names.product(item.productId);
    totals.push([info.code, info.name, item.qty, info.unit]);
  }
  return { releases, totals };
}

/** What to tell the user when a save does not come back with a release. */
export function saveFailureMessage(status: number, body: { error?: string; check?: unknown }): string {
  const message = body.error || "Failed to save the release.";
  if (status === 409 && body.check) return `${message} Enter or correct the count in Stock on Hand.`;
  // After a server error the release may have been saved: re-entering blindly could deduct twice.
  if (status >= 500) return `${message} Check the release list before trying again.`;
  return message;
}

/** Customers to offer, plus whichever company is selected (a DR can fill in one that is not a customer). */
export function releaseCompanyOptions<T extends { companyId: string; companyName: string; customer: boolean }>(companies: T[], selectedId: string): T[] {
  return companies
    .filter((c) => c.customer || c.companyId === selectedId)
    .sort((a, b) => a.companyName.localeCompare(b.companyName));
}
