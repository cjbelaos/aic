import {
  conflictMessage,
  isVehicleBookable,
  type BookingInput,
  type VehicleBooking,
} from "@/lib/vehicleSchedule/core";

/** A refusal the page shows as is, with its HTTP status. */
export class BookingError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "BookingError";
  }
}

export interface VehicleRef {
  vehicleId: string;
  makeAndModel: string;
  licensePlate: string;
  status: string;
}

/** Reads and writes made inside one save, which holds the vehicle's lock until it commits. */
export interface BookingTx {
  byId(bookingId: string): Promise<VehicleBooking | null>;
  vehicle(vehicleId: string): Promise<VehicleRef | null>;
  departmentExists(departmentId: number): Promise<boolean>;
  /** The ids among `userIds` that are not active AIC users. */
  unknownUsers(userIds: readonly string[]): Promise<string[]>;
  overlapping(vehicleId: string, startAt: string, endAt: string, excludeBookingId?: string): Promise<VehicleBooking[]>;
  insert(input: BookingInput): Promise<VehicleBooking>;
  update(bookingId: string, input: BookingInput): Promise<VehicleBooking>;
  remove(bookingId: string): Promise<boolean>;
}

export interface BookingRepository {
  list(fromIso: string, toIso: string): Promise<VehicleBooking[]>;
  /** Runs `work` in one transaction stamped with `actor`, holding a lock on the vehicle so two saves cannot both pass the overlap check. */
  withVehicleLock<T>(actor: string, vehicleId: string, work: (tx: BookingTx) => Promise<T>): Promise<T>;
  /** A plain transaction for deletes. */
  transaction<T>(actor: string, work: (tx: BookingTx) => Promise<T>): Promise<T>;
}

export function vehicleLabel(vehicle: Pick<VehicleRef, "makeAndModel" | "licensePlate">): string {
  return vehicle.licensePlate ? `${vehicle.makeAndModel} (${vehicle.licensePlate})` : vehicle.makeAndModel;
}

async function checkReferences(tx: BookingTx, input: BookingInput): Promise<VehicleRef> {
  const vehicle = await tx.vehicle(input.vehicleId);
  if (!vehicle) throw new BookingError("That vehicle is no longer on the Vehicles list.", 400);
  if (!isVehicleBookable(vehicle.status)) {
    throw new BookingError(`${vehicleLabel(vehicle)} is marked Inactive on the Vehicles page, so it can't be booked.`, 409);
  }
  if (input.departmentId !== null && !(await tx.departmentExists(input.departmentId))) {
    throw new BookingError("That department no longer exists.", 400);
  }
  if (input.assignedUserIds.length && (await tx.unknownUsers(input.assignedUserIds)).length) {
    throw new BookingError("One of the chosen users is no longer an active AIC user.", 400);
  }
  const conflicts = await tx.overlapping(input.vehicleId, input.startAt, input.endAt);
  if (conflicts.length) throw new BookingError(conflictMessage(vehicleLabel(vehicle), conflicts[0]), 409);
  return vehicle;
}

export async function createBooking(repo: BookingRepository, actor: string, input: BookingInput): Promise<VehicleBooking> {
  return repo.withVehicleLock(actor, input.vehicleId, async (tx) => {
    await checkReferences(tx, input);
    return tx.insert(input);
  });
}

export async function updateBooking(repo: BookingRepository, actor: string, bookingId: string, input: BookingInput): Promise<VehicleBooking> {
  return repo.withVehicleLock(actor, input.vehicleId, async (tx) => {
    const existing = await tx.byId(bookingId);
    if (!existing) throw new BookingError("This booking was deleted. Refresh the calendar.", 404);
    const vehicle = await tx.vehicle(input.vehicleId);
    if (!vehicle) throw new BookingError("That vehicle is no longer on the Vehicles list.", 400);
    // An existing booking keeps its vehicle even after the vehicle is set Inactive, so its notes can still be fixed.
    if (!isVehicleBookable(vehicle.status) && existing.vehicleId !== input.vehicleId) {
      throw new BookingError(`${vehicleLabel(vehicle)} is marked Inactive on the Vehicles page, so it can't be booked.`, 409);
    }
    if (input.departmentId !== null && !(await tx.departmentExists(input.departmentId))) {
      throw new BookingError("That department no longer exists.", 400);
    }
    const unknown = input.assignedUserIds.length ? await tx.unknownUsers(input.assignedUserIds) : [];
    // Users already on the booking may stay even if deactivated since; new ones must be active.
    if (unknown.some((id) => !existing.assignedUserIds.includes(id))) {
      throw new BookingError("One of the chosen users is no longer an active AIC user.", 400);
    }
    const conflicts = await tx.overlapping(input.vehicleId, input.startAt, input.endAt, bookingId);
    if (conflicts.length) throw new BookingError(conflictMessage(vehicleLabel(vehicle), conflicts[0]), 409);
    return tx.update(bookingId, input);
  });
}

export async function deleteBooking(repo: BookingRepository, actor: string, bookingId: string): Promise<void> {
  const removed = await repo.transaction(actor, (tx) => tx.remove(bookingId));
  if (!removed) throw new BookingError("This booking was already deleted.", 404);
}
