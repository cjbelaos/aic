import { dbQuery, inTransaction, pgErrorCode, txQuery } from "@/lib/db/postgres";
import { decodeUserIds, encodeUserIds, type BookingInput, type VehicleBooking } from "@/lib/vehicleSchedule/core";
import { BookingError, type BookingRepository, type BookingTx, type VehicleRef } from "@/lib/vehicleSchedule/service";

/** Postgres store for aic.vehicle_bookings (supabase/migrations/20261222090000_vehicle_bookings.sql). */
type Row = {
  booking_id: string; vehicle_id: string; start_at: Date; end_at: Date; department_id: number | null;
  assigned_user_ids: string | null; purpose: string; notes: string | null;
  created_by: string | null; created_at: Date | null; updated_by: string | null; updated_at: Date | null;
};

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : undefined);
const toBooking = (r: Row): VehicleBooking => ({
  bookingId: r.booking_id,
  vehicleId: r.vehicle_id,
  startAt: new Date(r.start_at).toISOString(),
  endAt: new Date(r.end_at).toISOString(),
  departmentId: r.department_id,
  assignedUserIds: decodeUserIds(r.assigned_user_ids),
  purpose: r.purpose,
  notes: r.notes ?? "",
  createdBy: r.created_by ?? undefined,
  createdAt: iso(r.created_at),
  updatedBy: r.updated_by ?? undefined,
  updatedAt: iso(r.updated_at),
});

const COLUMNS = "booking_id, vehicle_id, start_at, end_at, department_id, assigned_user_ids, purpose, notes, created_by, created_at, updated_by, updated_at";
const values = (input: BookingInput) => [
  input.vehicleId, input.startAt, input.endAt, input.departmentId, encodeUserIds(input.assignedUserIds) || null, input.purpose, input.notes || null,
];

/** The overlap constraint answers two saves that slipped past the check at once. */
function translate(error: unknown): never {
  const code = pgErrorCode(error);
  if (code === "23P01") throw new BookingError("This vehicle was just booked for an overlapping time. Refresh the calendar and choose another time.", 409);
  if (code === "23503") throw new BookingError("The vehicle or department was just removed. Refresh the calendar.", 409);
  throw error;
}

const tx: BookingTx = {
  async byId(bookingId) {
    const rows = await txQuery<Row>(`select ${COLUMNS} from aic.vehicle_bookings where booking_id = $1`, [bookingId]);
    return rows[0] ? toBooking(rows[0]) : null;
  },
  async vehicle(vehicleId) {
    const rows = await txQuery<{ vehicle_id: string; make_model: string | null; license_plate: string | null; status: string | null }>(
      "select vehicle_id, make_model, license_plate, status from aic.vehicles where vehicle_id = $1", [vehicleId]);
    const r = rows[0];
    return r ? ({ vehicleId: r.vehicle_id, makeAndModel: r.make_model ?? r.vehicle_id, licensePlate: r.license_plate ?? "", status: r.status ?? "" } satisfies VehicleRef) : null;
  },
  async departmentExists(departmentId) {
    return (await txQuery("select 1 from aic.departments where department_id = $1", [departmentId])).length > 0;
  },
  async unknownUsers(userIds) {
    const rows = await txQuery<{ user_id: string }>(
      "select user_id from aic.users where user_id = any($1::text[]) and upper(coalesce(status, '')) <> 'INACTIVE'", [userIds]);
    const known = new Set(rows.map((r) => r.user_id));
    return userIds.filter((id) => !known.has(id));
  },
  async overlapping(vehicleId, startAt, endAt, excludeBookingId) {
    const rows = await txQuery<Row>(
      `select ${COLUMNS} from aic.vehicle_bookings
        where vehicle_id = $1 and start_at < $3 and end_at > $2 and booking_id <> coalesce($4, '')
        order by start_at`,
      [vehicleId, startAt, endAt, excludeBookingId ?? null]);
    return rows.map(toBooking);
  },
  async insert(input) {
    try {
      const rows = await txQuery<Row>(
        `insert into aic.vehicle_bookings (vehicle_id, start_at, end_at, department_id, assigned_user_ids, purpose, notes)
         values ($1, $2, $3, $4, $5, $6, $7) returning ${COLUMNS}`, values(input));
      return toBooking(rows[0]);
    } catch (error) {
      return translate(error);
    }
  },
  async update(bookingId, input) {
    try {
      const rows = await txQuery<Row>(
        `update aic.vehicle_bookings set vehicle_id = $2, start_at = $3, end_at = $4, department_id = $5, assigned_user_ids = $6, purpose = $7, notes = $8
          where booking_id = $1 returning ${COLUMNS}`, [bookingId, ...values(input)]);
      if (!rows[0]) throw new BookingError("This booking was deleted. Refresh the calendar.", 404);
      return toBooking(rows[0]);
    } catch (error) {
      return translate(error);
    }
  },
  async remove(bookingId) {
    return (await txQuery("delete from aic.vehicle_bookings where booking_id = $1 returning booking_id", [bookingId])).length > 0;
  },
};

export const pgBookingRepository: BookingRepository = {
  async list(fromIso, toIso) {
    const rows = await dbQuery<Row>(
      `select ${COLUMNS} from aic.vehicle_bookings where start_at < $2 and end_at > $1 order by start_at, vehicle_id`, [fromIso, toIso]);
    return rows.map(toBooking);
  },
  withVehicleLock(actor, vehicleId, work) {
    return inTransaction(actor, async () => {
      await txQuery("select pg_advisory_xact_lock(hashtext($1))", [`aic:vehicle-booking:${vehicleId}`]);
      return work(tx);
    });
  },
  transaction(actor, work) {
    return inTransaction(actor, () => work(tx));
  },
};
