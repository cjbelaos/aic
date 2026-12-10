import type { Contract, ContractItem } from "../../types/contract.ts";
import type { ContractRelease } from "../../types/contract-release.ts";
import type { ContractLine, DeliveryItem } from "../../types/deliveryReceipt.ts";
import { effectiveContractStatus } from "../contractStatus.ts";
import { computeItemLedger } from "./ledger.ts";

/** Release rows these lines produce: one for what is delivered now, one for an advance. */
export const releaseRowCount = (lines: ContractLine[]): number =>
  lines.reduce((n, line) => n + (line.quantity > 0 ? 1 : 0) + ((line.advance ?? 0) > 0 ? 1 : 0), 0);

/**
 * Validates the contract entitlements a DR payload claims to release.
 * Pure: the caller supplies the sheet data. Returns the first problem found.
 */
export function validateContractLines(input: {
  lines: ContractLine[];
  companyId: string;
  /** The DR's FOR client; must equal the agreement's (blank only with blank). */
  forCompanyId?: string;
  salesOrderId?: string;
  items: DeliveryItem[];
  contractItems: ContractItem[];
  contracts: Contract[];
  /** DR date; release rows are dated with it, so it must be YYYY-MM-DD. */
  date: string;
  today: string;
}): { error: string } | { ok: true } {
  const { lines, companyId, forCompanyId, salesOrderId, items, contractItems, contracts, date, today } = input;
  if (!lines.length) return { ok: true };
  if (salesOrderId) return { error: "Contract releases cannot be recorded on a DR linked to a Sales Order." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return { error: "A DR that releases contract items needs a valid date (YYYY-MM-DD)." };

  let agreementId = "";
  for (const line of lines) {
    const item = contractItems.find((ci) => ci.id === line.contractItemId);
    if (!item) return { error: `Contract item ${line.contractItemId} not found.` };
    if (item.status !== "Active") return { error: `Contract item ${item.id} is inactive.` };
    const contract = contracts.find((c) => c.id === item.contractId);
    if (!contract) return { error: `Agreement ${item.contractId} for contract item ${item.id} not found.` };
    if (contract.companyId !== companyId) return { error: `Contract item ${item.id} belongs to a different customer.` };
    if ((contract.forCompanyId || "") !== (forCompanyId || "")) return { error: `Agreement ${contract.id} is for a different client than this DR.` };
    if (effectiveContractStatus(contract, today) !== "Active") return { error: `Agreement ${contract.id} is not active.` };

    const idx = line.deliveryLineIndex;
    if (!Number.isInteger(idx) || idx < 0 || idx >= items.length) {
      return { error: `Contract item ${item.id} points at a DR line that does not exist.` };
    }
    const dl = items[idx];
    const sameProduct =
      item.productId && dl.productId
        ? item.productId === dl.productId
        : item.productCode.trim().toLowerCase() === (dl.productCode || "").trim().toLowerCase();
    if (!sameProduct) return { error: `DR line ${idx + 1} product does not match contract item ${item.id}.` };

    const q = line.quantity;
    const advance = line.advance ?? 0;
    if (!Number.isInteger(q) || !Number.isInteger(advance) || q < 0 || advance < 0 || q + advance < 1 || q + advance > Number(dl.quantity)) {
      return { error: `Contract item ${item.id} quantity must be a whole number from 1 to the DR line's quantity (${dl.quantity}).` };
    }

    if (agreementId && agreementId !== contract.id) {
      return { error: "A DR can release items from one agreement only." };
    }
    agreementId = contract.id;
  }
  return { ok: true };
}

/**
 * Dates each advanced item's next period. An advance is dated there, and a
 * release pays the oldest open period first, so everything owed on the item
 * must be on this DR; at most one period can be held. Lines must already be validated.
 */
export function planAdvance(input: {
  lines: ContractLine[];
  contractItems: ContractItem[];
  contracts: Contract[];
  releases: ContractRelease[];
  drStatus: Map<number, string>;
  /** DR date. */
  date: string;
  today: string;
}): { error: string } | { dates: Map<string, string> } {
  const dates = new Map<string, string>();
  for (const id of new Set(input.lines.filter((l) => (l.advance ?? 0) > 0).map((l) => l.contractItemId))) {
    const item = input.contractItems.find((ci) => ci.id === id)!;
    const contract = input.contracts.find((c) => c.id === item.contractId)!;
    const ledger = computeItemLedger(item, contract, input.releases, input.drStatus, input.date);
    const next = ledger.upcoming[0];
    if (!next) return { error: `Agreement ${contract.id} has no next period to advance ${item.productCode} for.` };
    // Backdated: that period is already running, so the delivery is not an advance.
    if (next <= input.today) return { error: `The next period after this DR date has already started, so ${item.productCode} can't be advanced on it.` };
    const mine = input.lines.filter((l) => l.contractItemId === id);
    if (mine.reduce((n, l) => n + l.quantity, 0) < ledger.owedNow) {
      return { error: `Release all ${ledger.owedNow} owed of ${item.productCode} on this DR before advancing.` };
    }
    const room = item.entitledQty - ledger.advancedQty;
    if (mine.reduce((n, l) => n + (l.advance ?? 0), 0) > room) {
      return { error: `You can advance at most ${Math.max(0, room)} of ${item.productCode} for the next period.` };
    }
    dates.set(id, next);
  }
  return { dates };
}

/**
 * Entitlements a DR releases when no form picked them (a finalized draft): the
 * first Active item of the same product on the customer's active agreements for
 * the same FOR client. One agreement per DR, as on the create form.
 */
export function contractLinesForDelivery(input: {
  companyId: string;
  forCompanyId?: string;
  items: DeliveryItem[];
  contractItems: ContractItem[];
  contracts: Contract[];
  today: string;
}): ContractLine[] {
  const open = new Set(input.contracts
    .filter((c) => c.companyId === input.companyId && (c.forCompanyId || "") === (input.forCompanyId || "")
      && effectiveContractStatus(c, input.today) === "Active")
    .map((c) => c.id));
  const candidates = input.contractItems.filter((ci) => ci.status === "Active" && open.has(ci.contractId));
  let agreementId = "";
  return input.items.flatMap((dl, deliveryLineIndex) => {
    const quantity = Number(dl.quantity);
    if (!dl.productCode || !Number.isInteger(quantity) || quantity < 1) return [];
    const item = candidates.find((ci) => ci.productId && dl.productId
      ? ci.productId === dl.productId
      : ci.productCode.trim().toLowerCase() === dl.productCode.trim().toLowerCase());
    if (!item || (agreementId && item.contractId !== agreementId)) return [];
    agreementId = item.contractId;
    return [{ contractItemId: item.id, quantity, deliveryLineIndex }];
  });
}

/**
 * Release rows for one DR, with sequential ids after `lastReleaseId` so a batch
 * never reuses an id. Lines must already be validated.
 */
export function buildContractReleaseRows(input: {
  lines: ContractLine[];
  contractItems: ContractItem[];
  lastReleaseId: string;
  date: string;
  releasedBy: string;
  remarks?: string;
  drNumber: number;
  /** From planAdvance; needed when a line carries an advance. */
  advanceDates?: Map<string, string>;
  periodOf: (frequency: string, date: string) => { year: number; month: number; quarter: number };
}): ContractRelease[] {
  let n = Number.parseInt(String(input.lastReleaseId).replace(/^REL-/, ""), 10);
  if (!Number.isFinite(n)) n = 0;
  return input.lines.flatMap((line) => {
    const item = input.contractItems.find((ci) => ci.id === line.contractItemId)!;
    const row = (releaseDate: string, quantity: number, remarks?: string): ContractRelease => {
      const period = input.periodOf(item.frequency, releaseDate);
      return {
        id: `REL-${String(++n).padStart(4, "0")}`,
        contractItemId: item.id,
        contractId: item.contractId,
        periodYear: period.year,
        periodMonth: period.month,
        periodQuarter: period.quarter,
        frequency: item.frequency,
        releaseDate,
        quantity,
        releasedBy: input.releasedBy,
        remarks,
        status: "Completed",
        drNumber: input.drNumber,
      };
    };
    const rows: ContractRelease[] = [];
    if (line.quantity > 0) rows.push(row(input.date, line.quantity, input.remarks));
    const advance = line.advance ?? 0;
    if (advance > 0) {
      const note = `(advance, delivered ${input.date})`;
      rows.push(row(input.advanceDates!.get(item.id)!, advance, input.remarks ? `${input.remarks} ${note}` : note));
    }
    return rows;
  });
}
