/** A quantity in one unit; unit is "" when the product has none. */
export interface UnitQty {
  unit: string;
  qty: number;
}

/** Totals per unit, in first-seen order. Zero quantities are dropped. */
export function sumByUnit(entries: UnitQty[]): UnitQty[] {
  const totals = new Map<string, number>();
  for (const e of entries) if (e.qty > 0) totals.set(e.unit, (totals.get(e.unit) ?? 0) + e.qty);
  return [...totals].map(([unit, qty]) => ({ unit, qty }));
}

/** What a release DR will ship, and what stays owed on the agreement afterwards. */
export function releaseSummary(
  items: { contractItemId: string; productName: string; unit: string; owedNow: number }[],
  rows: { contractItemId: string; quantity: number; advance: number; unit: string }[],
) {
  // Only the delivered-now quantity pays what is owed; an advance pays a later period.
  const now = new Map(rows.filter((r) => r.contractItemId).map((r) => [r.contractItemId, r.quantity + r.advance > 0 ? r.quantity : 0]));
  return {
    releasing: sumByUnit(rows.map((r) => ({ unit: r.unit, qty: r.quantity + r.advance }))),
    remaining: sumByUnit(items.map((i) => ({ unit: i.unit, qty: i.owedNow - (now.get(i.contractItemId) ?? 0) }))),
    skipped: items.filter((i) => i.owedNow > 0 && !now.get(i.contractItemId)).map((i) => i.productName),
  };
}
