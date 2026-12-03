import { getCompanies } from "@/lib/companySheets";
import { getDeliveryReceipts } from "@/lib/deliverySheets";
import { getUsers } from "@/lib/userSheets";
import {
  checkDrParts,
  manilaToday,
  mergeReleaseItems,
  releaseMovements,
  resolveReleaseDr,
  toIsoDate,
  validateReleaseInput,
  type AccessLevel,
  type ReleaseDr,
  type ReleaseInput,
  type StockCheck,
  type StockMovement,
} from "@/lib/inventory/domain";
import { withInventoryLock } from "@/lib/inventory/lock";
import { toReleaseViews, type ReleaseView } from "@/lib/inventory/releaseReport";
import { appendRelease, listReleases, setReleaseStatus } from "@/lib/inventory/releaseSheets";
import { InventoryBlockedError, InventoryValidationError, labels, loadBalances, requireAction } from "@/lib/inventory/service";
import { appendMovements, listMovements, setMovementStatus } from "@/lib/inventory/sheets";

// Stock releases: parts handed to a technician and consumed. Unlike DRs and
// transfers there is no approval step: only going below zero refuses a save, so
// resolveDocumentStatus is deliberately not used here.

type Actor = { userId: string; level: AccessLevel };

export async function listReleaseDrs(): Promise<ReleaseDr[]> {
  return (await getDeliveryReceipts())
    .filter((dr) => dr.drNumber > 0)
    .map((dr) => ({ drNumber: dr.drNumber, date: dr.date, companyId: dr.companyId, forCompanyId: dr.forCompanyId ?? "", status: dr.status }));
}

async function activeMovementIds(releaseId: string): Promise<string[]> {
  return (await listMovements())
    .filter((m) => m.sourceType === "RELEASE" && m.sourceId === releaseId && m.status === "active")
    .map((m) => m.movementId);
}

export async function createRelease(input: ReleaseInput, actor: Actor): Promise<{ release: ReleaseView; check: StockCheck }> {
  requireAction(actor, "release:create");
  return withInventoryLock(async () => {
    const [{ balances, tracked }, names, users, companies, drs] = await Promise.all([
      loadBalances(),
      labels(),
      getUsers(),
      getCompanies(),
      input.drNumber === null ? Promise.resolve([]) : listReleaseDrs(),
    ]);
    const shapeError = validateReleaseInput(input, tracked, manilaToday(), names.product);
    if (shapeError) throw new InventoryValidationError(shapeError);
    if (!names.activeWarehouse(input.warehouseId)) throw new InventoryValidationError("Choose an active warehouse.");
    const technician = users.find((u) => u.userId === input.technicianUserId);
    if (!technician) throw new InventoryValidationError("The selected technician was not found.");
    const link = resolveReleaseDr(input.drNumber, input.companyId, drs);
    if ("error" in link) throw new InventoryValidationError(link.error);
    if (link.companyId && !companies.some((c) => c.companyId === link.companyId)) throw new InventoryValidationError("The selected customer was not found.");

    const date = toIsoDate(input.date) as string;
    const items = mergeReleaseItems(input.items);
    // Lines dated before their opening count are recorded but already reflected in the count.
    const check = checkDrParts(balances, input.warehouseId, items.map((i) => ({ productId: i.productId, quantity: i.qty })), tracked, date);
    if (check.result === "blocked") {
      const short = check.lines
        .filter((l) => l.result === "blocked")
        .map((l) => `Not enough stock at ${names.warehouse(l.warehouseId)}: ${names.product(l.productId)} needs ${l.requested}, ${l.onHand} on hand`);
      throw new InventoryBlockedError(`${short.join(". ")}.`, check);
    }

    const now = new Date().toISOString();
    // Header first: a stock line without a visible release would drift silently.
    const header = await appendRelease({
      date, warehouseId: input.warehouseId, technicianUserId: technician.userId, technicianName: technician.fullName,
      purpose: input.purpose, companyId: link.companyId, drNumber: input.drNumber, note: input.note.trim(),
      status: "released", createdBy: actor.userId, createdAt: now,
    }, actor.userId);
    let written: StockMovement[];
    try {
      written = await appendMovements(releaseMovements({ ...header, items }, actor.userId, now));
    } catch (error) {
      try {
        // Only mark it cancelled once no line can still be deducting.
        await setMovementStatus(await activeMovementIds(header.releaseId), "void", actor.userId);
        await setReleaseStatus(header.releaseId, "cancelled", actor.userId);
      } catch (cleanupError) {
        console.error(`Cleanup of failed release ${header.releaseNo} failed; it will list as incomplete.`, cleanupError);
      }
      throw error;
    }
    return { release: toReleaseViews([header], written)[0], check };
  });
}

export async function cancelRelease(releaseId: string, actor: Actor): Promise<ReleaseView> {
  requireAction(actor, "release:cancel");
  return withInventoryLock(async () => {
    const release = (await listReleases()).find((r) => r.releaseId === releaseId);
    if (!release) throw new InventoryValidationError(`Stock release "${releaseId}" was not found.`);
    if (release.status === "cancelled") throw new InventoryValidationError("This release is already cancelled.");
    // Lines first: if the header write then fails, the release shows as incomplete and can be cancelled again.
    await setMovementStatus(await activeMovementIds(releaseId), "void", actor.userId);
    await setReleaseStatus(releaseId, "cancelled", actor.userId);
    return toReleaseViews([{ ...release, status: "cancelled" }], await listMovements())[0];
  });
}
