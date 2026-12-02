// Inventory domain rules (stock on hand per product per warehouse).
//
// Pure helpers shared by the Sheets layer, the service, the API routes and the
// pages. Keep this module free of "@/" imports so the focused tests can compile it.
//
// Balances are derived, never stored: manual entries and transfers come from the
// StockMovements log, outs come straight from counted Delivery Receipt lines.

import { format } from "date-fns";
import { parseDeliveryDate } from "../deliverySerials.ts";
import { lineSources, type WarehouseSource } from "../deliverySources.ts";
import { isExecutivePositionTitle } from "../positionUtils.ts";

export type MovementType = "OPENING" | "RECEIVED" | "RETURN" | "ADJUSTMENT" | "TRANSFER_OUT" | "TRANSFER_IN" | "RELEASE";
export type MovementSourceType = "ENTRY" | "TRANSFER" | "RELEASE";
export type AccessLevel = "view" | "operate" | "manage";
export type LineResult = "ok" | "needs_approval" | "blocked";

export interface StockMovement {
  movementId: string;
  date: string;
  warehouseId: string;
  productId: string;
  /** Signed quantity: positive adds stock, negative removes it. */
  qty: number;
  type: MovementType;
  sourceType: MovementSourceType;
  sourceId: string;
  referenceNo: string;
  note: string;
  status: "active" | "void";
  createdBy: string;
  createdAt: string;
}

export interface DrStockLine {
  drNumber: number;
  date: string;
  status: string;
  warehouseId: string;
  productId: string;
  quantity: number;
}

export interface SafetyStockRow {
  warehouseId: string;
  productId: string;
  qty: number;
}

export interface StockBalance {
  warehouseId: string;
  productId: string;
  openingDate: string | null;
  onHand: number;
  safetyStock: number;
  available: number;
}

export interface LineCheck {
  warehouseId: string;
  productId: string;
  requested: number;
  onHand: number;
  safetyStock: number;
  available: number;
  result: LineResult;
  safetyUsed: number;
  shortfall: number;
}

/** A DR part dated before its opening count: it does not deduct stock and is not checked. */
export interface SkippedLine {
  warehouseId: string;
  productId: string;
  requested: number;
  openingDate: string;
}

export interface StockCheck {
  result: LineResult;
  lines: LineCheck[];
  /** DR parts skipped because the DR date is before their opening count; present only when non-empty. */
  skipped?: SkippedLine[];
}

export type InventoryAction =
  | "entry:OPENING"
  | "entry:RECEIVED"
  | "entry:RETURN"
  | "entry:ADJUSTMENT"
  | "entry:void"
  | "safety:set"
  | "transfer:create"
  | "transfer:cancel"
  | "approval:decide"
  | "release:create"
  | "release:cancel";

export const COUNTED_DR_STATUSES: readonly string[] = ["created", "printed", "completed"];

export function isCountedDrStatus(status: string): boolean {
  return COUNTED_DR_STATUSES.includes(String(status ?? "").trim().toLowerCase());
}

export function toIsoDate(raw: string): string | null {
  const date = parseDeliveryDate(raw);
  return date ? format(date, "yyyy-MM-dd") : null;
}

export function stockKey(warehouseId: string, productId: string): string {
  return `${warehouseId}|${productId}`;
}

export function computeBalances(input: {
  movements: StockMovement[];
  drLines: DrStockLine[];
  safety: SafetyStockRow[];
  trackedProductIds: ReadonlySet<string>;
  exclude?: { drNumber?: number; transferId?: string };
}): Map<string, StockBalance> {
  const { trackedProductIds, exclude } = input;
  const relevant = (warehouseId: string, productId: string) =>
    Boolean(warehouseId) && Boolean(productId) && trackedProductIds.has(productId);

  const active = input.movements.filter(
    (m) =>
      m.status !== "void" &&
      relevant(m.warehouseId, m.productId) &&
      !(exclude?.transferId && m.sourceType === "TRANSFER" && m.sourceId === exclude.transferId),
  );

  const balances = new Map<string, StockBalance>();
  const ensure = (warehouseId: string, productId: string): StockBalance => {
    const key = stockKey(warehouseId, productId);
    let balance = balances.get(key);
    if (!balance) {
      balance = { warehouseId, productId, openingDate: null, onHand: 0, safetyStock: 0, available: 0 };
      balances.set(key, balance);
    }
    return balance;
  };

  for (const m of active) {
    if (m.type !== "OPENING") continue;
    const date = toIsoDate(m.date);
    const balance = ensure(m.warehouseId, m.productId);
    if (date && (!balance.openingDate || date < balance.openingDate)) balance.openingDate = date;
  }

  // Fail closed: a document whose date cannot be read still counts once the pair
  // has an opening; only a readable date before the opening excludes it.
  const counts = (balance: StockBalance, rawDate: string) => {
    if (balance.openingDate === null) return false;
    const date = toIsoDate(rawDate);
    return date === null || date >= balance.openingDate;
  };

  for (const m of active) {
    const balance = ensure(m.warehouseId, m.productId);
    if (counts(balance, m.date)) balance.onHand += m.qty;
  }

  for (const line of input.drLines) {
    if (!relevant(line.warehouseId, line.productId) || !isCountedDrStatus(line.status)) continue;
    if (exclude?.drNumber !== undefined && line.drNumber === exclude.drNumber) continue;
    const balance = ensure(line.warehouseId, line.productId);
    if (counts(balance, line.date)) balance.onHand -= line.quantity;
  }

  for (const row of input.safety) {
    if (!relevant(row.warehouseId, row.productId)) continue;
    ensure(row.warehouseId, row.productId).safetyStock = row.qty;
  }

  for (const balance of balances.values()) balance.available = balance.onHand - balance.safetyStock;
  return balances;
}

const RESULT_RANK: Record<LineResult, number> = { ok: 0, needs_approval: 1, blocked: 2 };

/**
 * Classifies requested stock per (warehouse, product). A line's own warehouseId
 * wins over `warehouseId` (DR lines split across warehouses); lines with no
 * effective warehouse or an untracked product are skipped.
 */
export function checkLines(
  balances: Map<string, StockBalance>,
  warehouseId: string,
  lines: { warehouseId?: string; productId?: string; quantity: number }[],
  trackedProductIds: ReadonlySet<string>,
): StockCheck {
  const requested = new Map<string, { warehouseId: string; productId: string; quantity: number }>();
  for (const line of lines) {
    const productId = String(line.productId ?? "").trim();
    const lineWarehouse = String(line.warehouseId || warehouseId || "").trim();
    if (!productId || !lineWarehouse || !trackedProductIds.has(productId)) continue;
    const key = stockKey(lineWarehouse, productId);
    const entry = requested.get(key) ?? { warehouseId: lineWarehouse, productId, quantity: 0 };
    entry.quantity += Number(line.quantity) || 0;
    requested.set(key, entry);
  }

  const checked: LineCheck[] = [];
  let result: LineResult = "ok";
  for (const [key, { warehouseId: lineWarehouse, productId, quantity }] of requested) {
    const balance = balances.get(key);
    const onHand = balance?.onHand ?? 0;
    const safetyStock = balance?.safetyStock ?? 0;
    const available = onHand - safetyStock;
    const lineResult: LineResult = quantity > onHand ? "blocked" : quantity > available ? "needs_approval" : "ok";
    checked.push({
      warehouseId: lineWarehouse,
      productId,
      requested: quantity,
      onHand,
      safetyStock,
      available,
      result: lineResult,
      safetyUsed: lineResult === "needs_approval" ? quantity - Math.max(available, 0) : 0,
      shortfall: lineResult === "blocked" ? quantity - onHand : 0,
    });
    if (RESULT_RANK[lineResult] > RESULT_RANK[result]) result = lineResult;
  }
  return { result, lines: checked };
}

/** A DR's lines as warehouse parts for checkLines; productIds must already be resolved. */
export function drCheckLines(
  items: { productId?: string; quantity: number; sources?: WarehouseSource[] }[],
  headerWarehouseId: string,
): { warehouseId: string; productId: string; quantity: number }[] {
  return items.flatMap((item) =>
    lineSources(item, headerWarehouseId).map((s) => ({ warehouseId: s.warehouseId, productId: String(item.productId ?? ""), quantity: s.quantity })),
  );
}

export function resolveDocumentStatus(input: {
  requested: string;
  check: StockCheck;
  level: AccessLevel;
}): { status: string; selfApproved: boolean } | { error: string } {
  const requested = String(input.requested ?? "").trim().toLowerCase();
  if (requested === "draft") return { status: "draft", selfApproved: false };
  if (input.check.result === "blocked") return { error: "Not enough stock to save this document." };
  if (input.check.result === "needs_approval") {
    return input.level === "manage"
      ? { status: requested, selfApproved: true }
      : { status: "pending_approval", selfApproved: false };
  }
  return { status: requested, selfApproved: false };
}

function normalizeTitle(value: string): string {
  return String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, " ");
}

export function accessLevelFor(input: { positionTitle: string; superAdmin: boolean }): AccessLevel {
  if (input.superAdmin) return "manage";
  const title = normalizeTitle(input.positionTitle);
  if (title.includes("manager") || isExecutivePositionTitle(title)) return "manage";
  if (title === "staff" || title === "tech admin") return "operate";
  return "view";
}

const OPERATE_ACTIONS: ReadonlySet<InventoryAction> = new Set<InventoryAction>([
  "entry:OPENING",
  "entry:RECEIVED",
  "entry:RETURN",
  "entry:ADJUSTMENT",
  "transfer:create",
  "transfer:cancel",
  "release:create",
  "release:cancel",
]);

export function canPerform(level: AccessLevel, action: InventoryAction): boolean {
  if (level === "manage") return true;
  if (level === "operate") return OPERATE_ACTIONS.has(action);
  return false;
}

export function dateBeforeOpening(
  balances: Map<string, StockBalance>,
  warehouseId: string,
  productId: string,
  date: string,
): boolean {
  const openingDate = balances.get(stockKey(warehouseId, productId))?.openingDate;
  const iso = toIsoDate(date);
  return Boolean(openingDate && iso && iso < openingDate);
}

/**
 * Stock check for a DR's parts on `date`. Parts of a tracked product dated before
 * that warehouse's opening count are already left out of balances (the count came
 * after them), so they are reported in `skipped` instead of being checked.
 */
export function checkDrParts(
  balances: Map<string, StockBalance>,
  warehouseId: string,
  parts: { warehouseId?: string; productId?: string; quantity: number }[],
  trackedProductIds: ReadonlySet<string>,
  date: string,
): StockCheck {
  const counted: typeof parts = [];
  const skipped = new Map<string, SkippedLine>();
  for (const part of parts) {
    const productId = String(part.productId ?? "").trim();
    const partWarehouse = String(part.warehouseId || warehouseId || "").trim();
    if (productId && partWarehouse && trackedProductIds.has(productId) && dateBeforeOpening(balances, partWarehouse, productId, date)) {
      const key = stockKey(partWarehouse, productId);
      const entry = skipped.get(key) ?? { warehouseId: partWarehouse, productId, requested: 0, openingDate: balances.get(key)?.openingDate ?? "" };
      entry.requested += Number(part.quantity) || 0;
      skipped.set(key, entry);
    } else {
      counted.push(part);
    }
  }
  const check = checkLines(balances, warehouseId, counted, trackedProductIds);
  return skipped.size ? { ...check, skipped: [...skipped.values()] } : check;
}

export type EntryType = "OPENING" | "RECEIVED" | "RETURN" | "ADJUSTMENT";

export interface EntryInput {
  type: EntryType;
  warehouseId: string;
  date: string;
  note: string;
  lines: { productId: string; qty: number }[];
}

/**
 * Validates a manual stock entry against current balances.
 * Returns the products that need an automatic zero OPENING first (a first-ever
 * RECEIVED/RETURN for a warehouse+product), or the reason the entry is refused.
 */
export function validateEntry(
  input: EntryInput,
  balances: Map<string, StockBalance>,
  trackedProductIds: ReadonlySet<string>,
  label: (productId: string) => string = (id) => id,
): { error: string } | { needsOpening: string[] } {
  if (!input.warehouseId) return { error: "Choose a warehouse." };
  const date = toIsoDate(input.date);
  if (!date) return { error: "Enter a valid date." };
  if (!input.lines.length) return { error: "Add at least one product." };
  if (input.type === "ADJUSTMENT" && !input.note.trim()) return { error: "A note is required for adjustments." };

  const seen = new Set<string>();
  const needsOpening: string[] = [];
  for (const line of input.lines) {
    const name = label(line.productId);
    if (!trackedProductIds.has(line.productId)) return { error: `${name} is not in a category that tracks inventory.` };
    const qty = Number(line.qty);
    if (!Number.isFinite(qty)) return { error: `Enter a quantity for ${name}.` };
    if (input.type === "ADJUSTMENT") {
      if (qty === 0) return { error: `The adjustment for ${name} cannot be 0.` };
    } else if (input.type === "OPENING" ? qty < 0 : qty <= 0) {
      return { error: input.type === "OPENING" ? `The opening count for ${name} cannot be negative.` : `The quantity for ${name} must be greater than 0.` };
    }
    if (input.type === "OPENING" && seen.has(line.productId)) return { error: `${name} is listed more than once.` };
    seen.add(line.productId);

    const balance = balances.get(stockKey(input.warehouseId, line.productId));
    const openingDate = balance?.openingDate ?? null;
    if (input.type === "OPENING") {
      if (openingDate) return { error: `${name} already has an opening count at this warehouse. Use an adjustment for a recount.` };
      continue;
    }
    if (!openingDate) {
      if (input.type === "ADJUSTMENT") return { error: `Enter the opening count for ${name} at this warehouse first.` };
      if (!needsOpening.includes(line.productId)) needsOpening.push(line.productId);
      continue;
    }
    if (date < openingDate) return { error: `${name} cannot be dated before its opening count (${openingDate}).` };
  }

  if (input.type === "ADJUSTMENT") {
    const change = new Map<string, number>();
    for (const line of input.lines) change.set(line.productId, (change.get(line.productId) ?? 0) + Number(line.qty));
    for (const [productId, delta] of change) {
      const onHand = balances.get(stockKey(input.warehouseId, productId))?.onHand ?? 0;
      if (onHand + delta < 0) return { error: `This adjustment would take ${label(productId)} below zero (${onHand} on hand).` };
    }
  }
  return { needsOpening };
}

/** Reason a movement cannot be voided, or null. */
export function validateVoid(
  movement: StockMovement,
  balances: Map<string, StockBalance>,
  label: (productId: string) => string = (id) => id,
): string | null {
  if (movement.status === "void") return "This entry is already void.";
  if (movement.sourceType === "TRANSFER") return "This line belongs to a stock transfer. Cancel the transfer instead.";
  if (movement.sourceType === "RELEASE") return "This line belongs to a stock release. Cancel the release instead.";
  if (movement.type === "OPENING" || movement.qty <= 0) return null;
  const onHand = balances.get(stockKey(movement.warehouseId, movement.productId))?.onHand ?? 0;
  if (onHand - movement.qty < 0) {
    return `Voiding this entry would take ${label(movement.productId)} below zero (${onHand} on hand).`;
  }
  return null;
}

/** Shape checks for a transfer; stock is checked separately with checkLines. */
export function validateTransferInput(
  input: { fromWarehouseId: string; toWarehouseId: string; date: string; items: { productId: string; qty: number }[] },
  trackedProductIds: ReadonlySet<string>,
  label: (productId: string) => string = (id) => id,
): string | null {
  if (!input.fromWarehouseId || !input.toWarehouseId) return "Choose both warehouses.";
  if (input.fromWarehouseId === input.toWarehouseId) return "Choose two different warehouses.";
  if (!toIsoDate(input.date)) return "Enter a valid date.";
  if (!input.items.length) return "Add at least one product.";
  for (const item of input.items) {
    const name = label(item.productId);
    if (!trackedProductIds.has(item.productId)) return `${name} is not in a category that tracks inventory.`;
    if (!(Number(item.qty) > 0)) return `The quantity for ${name} must be greater than 0.`;
  }
  return null;
}

/** Input checks for a DR stock guard: fail closed on unreadable dates, refuse zero/negative tracked lines. */
export function validateDrGuardInput(
  input: { date: string; lines: { productId?: string; quantity: number }[] },
  trackedProductIds: ReadonlySet<string>,
  label: (productId: string) => string = (id) => id,
): string | null {
  if (!toIsoDate(input.date)) return "Enter a valid delivery date.";
  for (const line of input.lines) {
    if (line.productId && trackedProductIds.has(line.productId) && !(Number(line.quantity) > 0)) {
      return `The quantity for ${label(line.productId)} must be greater than 0.`;
    }
  }
  return null;
}

export interface HistoryRow {
  id: string;
  date: string;
  warehouseId: string;
  productId: string;
  type: string;
  qty: number;
  status: string;
  referenceNo: string;
  note: string;
  by: string;
  source: { kind: MovementSourceType | "DR"; id: string; label: string };
}

/**
 * Movement history, newest first: stock movements (voided ones included) plus
 * counted and pending DR lines. A blank warehouse or product filter means all.
 */
export function buildHistoryRows(input: {
  movements: readonly StockMovement[];
  drLines: readonly DrStockLine[];
  transferNos: ReadonlyMap<string, string>;
  warehouseId?: string;
  productId?: string;
}): HistoryRow[] {
  const { warehouseId = "", productId = "" } = input;
  const matches = (w: string, p: string) => (!warehouseId || w === warehouseId) && (!productId || p === productId);
  const rows: HistoryRow[] = [
    ...input.movements
      .filter((m) => matches(m.warehouseId, m.productId))
      .map((m): HistoryRow => ({
        id: m.movementId,
        date: toIsoDate(m.date) ?? m.date,
        warehouseId: m.warehouseId,
        productId: m.productId,
        type: m.type,
        qty: m.qty,
        status: m.status,
        referenceNo: m.referenceNo,
        note: m.note,
        by: m.createdBy,
        source: m.sourceType === "RELEASE"
          ? { kind: "RELEASE", id: m.sourceId, label: m.referenceNo || m.sourceId }
          : m.sourceType === "TRANSFER"
          ? { kind: "TRANSFER", id: m.sourceId, label: input.transferNos.get(m.sourceId) ?? m.sourceId }
          : { kind: "ENTRY", id: m.movementId, label: m.referenceNo || m.movementId },
      })),
    ...input.drLines
      .filter((l) => matches(l.warehouseId, l.productId)
        && (isCountedDrStatus(l.status) || l.status.trim().toLowerCase() === "pending_approval"))
      .map((l): HistoryRow => {
        const label = l.drNumber > 0 ? `DR #${l.drNumber}` : "Pending DR";
        return {
          id: `DR-${l.drNumber}-${l.productId}`,
          date: toIsoDate(l.date) ?? l.date,
          warehouseId: l.warehouseId,
          productId: l.productId,
          type: "DR",
          qty: -l.quantity,
          status: isCountedDrStatus(l.status) ? "active" : "pending_approval",
          referenceNo: label,
          note: "",
          by: "",
          source: { kind: "DR", id: String(l.drNumber), label },
        };
      }),
  ];
  // Stable sort: same-day rows keep movements before deliveries.
  return rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/* ── Stock releases ────────────────────────────────────────────── */

/** Unknown values fall back to a manual entry. */
export function parseSourceType(raw: string): MovementSourceType {
  const value = String(raw ?? "").trim().toUpperCase();
  return value === "TRANSFER" || value === "RELEASE" ? value : "ENTRY";
}

export const RELEASE_PURPOSES: readonly string[] = ["PMS", "Repair", "Installation/Project", "Technician restock", "In-house maintenance", "Other"];

export interface ReleaseItem {
  productId: string;
  qty: number;
}

export interface ReleaseInput {
  date: string;
  warehouseId: string;
  technicianUserId: string;
  purpose: string;
  companyId: string;
  drNumber: number | null;
  note: string;
  items: ReleaseItem[];
}

export interface StockRelease {
  releaseId: string;
  releaseNo: string;
  date: string;
  warehouseId: string;
  technicianUserId: string;
  technicianName: string;
  purpose: string;
  companyId: string;
  drNumber: number | null;
  note: string;
  status: "released" | "cancelled";
  createdBy: string;
  createdAt: string;
}

/** The DR fields a release may link to. */
export interface ReleaseDr {
  drNumber: number;
  date: string;
  companyId: string;
  forCompanyId: string;
  status: string;
}

export function manilaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Shape checks for a release; stock is checked separately with checkDrParts. */
export function validateReleaseInput(
  input: ReleaseInput,
  trackedProductIds: ReadonlySet<string>,
  today: string,
  label: (productId: string) => string = (id) => id,
): string | null {
  const date = toIsoDate(input.date);
  if (!date) return "Enter a valid date.";
  if (date > today) return "The release date cannot be in the future.";
  if (!input.warehouseId) return "Choose a warehouse.";
  if (!input.technicianUserId) return "Choose a technician.";
  if (!RELEASE_PURPOSES.includes(input.purpose)) return "Choose a purpose.";
  if (input.purpose === "Other" && !input.note.trim()) return "Add a note explaining the purpose.";
  if (!input.items.length) return "Add at least one product.";
  for (const item of input.items) {
    const name = label(item.productId);
    if (!trackedProductIds.has(item.productId)) return `${name} is not in a category that tracks inventory.`;
    if (!(Number.isFinite(item.qty) && item.qty > 0)) return `The quantity for ${name} must be greater than 0.`;
  }
  return null;
}

/** One line per product, in first-seen order. */
export function mergeReleaseItems(items: ReleaseItem[]): ReleaseItem[] {
  const byProduct = new Map<string, number>();
  for (const item of items) byProduct.set(item.productId, Math.round(((byProduct.get(item.productId) ?? 0) + item.qty) * 10000) / 10000);
  return [...byProduct].map(([productId, qty]) => ({ productId, qty }));
}

/** `REL-{yyyy}-{0001}`, sequential per year of the release date. */
export function nextReleaseNo(existing: string[], date: string): string {
  const year = /^\d{4}/.exec(date)?.[0] ?? manilaToday().slice(0, 4);
  const prefix = `REL-${year}-`;
  const max = existing.reduce((n, no) => (no.startsWith(prefix) ? Math.max(n, Number.parseInt(no.slice(prefix.length), 10) || 0) : n), 0);
  return `${prefix}${String(max + 1).padStart(4, "0")}`;
}

export function isOfferableDr(status: string): boolean {
  return !["cancelled", "deleted", "void"].includes(String(status ?? "").trim().toLowerCase());
}

/** Checks the optional DR link and fills a blank customer from the DR. */
export function resolveReleaseDr(drNumber: number | null, companyId: string, drs: readonly ReleaseDr[]): { companyId: string } | { error: string } {
  if (drNumber === null) return { companyId };
  const dr = drs.find((d) => d.drNumber === drNumber);
  if (!dr || !isOfferableDr(dr.status)) return { error: `DR #${drNumber} cannot be linked.` };
  if (!companyId) return { companyId: dr.forCompanyId || dr.companyId };
  if (companyId !== dr.companyId && companyId !== dr.forCompanyId) return { error: `DR #${drNumber} belongs to a different customer.` };
  return { companyId };
}

/** The stock-out rows for a release: one negative movement per item. */
export function releaseMovements(
  release: Pick<StockRelease, "releaseId" | "releaseNo" | "date" | "warehouseId" | "note"> & { items: ReleaseItem[] },
  actor: string,
  now: string,
): Omit<StockMovement, "movementId">[] {
  return release.items.map((item) => ({
    date: release.date,
    warehouseId: release.warehouseId,
    productId: item.productId,
    qty: -item.qty,
    type: "RELEASE",
    sourceType: "RELEASE",
    sourceId: release.releaseId,
    referenceNo: release.releaseNo,
    note: release.note,
    status: "active",
    createdBy: actor,
    createdAt: now,
  }));
}
