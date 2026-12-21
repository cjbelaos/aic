import type { NextRequest } from "next/server";
import { getDepartments } from "@/lib/departmentSheets";
import { getUsers } from "@/lib/userSheets";
import { getVehicles } from "@/lib/vehicleSheets";
import { requireVehicleScheduleSession, scheduleJson } from "@/lib/vehicleSchedule/access";
import { parseBookingPayload, parseListRange } from "@/lib/vehicleSchedule/core";
import { pgBookingRepository } from "@/lib/vehicleSchedule/pgRepository";
import { BookingError, createBooking } from "@/lib/vehicleSchedule/service";

/**
 * GET /api/vehicle-schedule?from=yyyy-mm-dd&to=yyyy-mm-dd — bookings that touch those Manila days, with the
 * vehicles, departments and active users the calendar needs to show and pick them.
 */
export async function GET(request: NextRequest) {
  const session = await requireVehicleScheduleSession();
  if (session instanceof Response) return session;
  const range = parseListRange(request.nextUrl.searchParams.get("from"), request.nextUrl.searchParams.get("to"));
  if (!range) return scheduleJson({ error: "Give a from and to date (yyyy-mm-dd), at most 100 days apart." }, 400);
  try {
    const [bookings, vehicles, departments, users] = await Promise.all([
      pgBookingRepository.list(range.from, range.to), getVehicles(), getDepartments(), getUsers(),
    ]);
    return scheduleJson({
      bookings,
      vehicles: vehicles.map((v) => ({ vehicleId: v.vehicleId, makeAndModel: v.makeAndModel, licensePlate: v.licensePlate, status: v.status })),
      departments: departments.map((d) => ({ departmentId: d.departmentId, departmentName: d.departmentName })),
      users: users.map((u) => ({ userId: u.userId, fullName: u.fullName, departmentId: u.departmentId, active: u.active })),
    });
  } catch (error) {
    console.error("Failed to load the vehicle schedule:", error);
    return scheduleJson({ error: "Could not load the vehicle schedule. Try again." }, 500);
  }
}

/** POST /api/vehicle-schedule — books a vehicle; refuses an overlap or an inactive vehicle. */
export async function POST(request: NextRequest) {
  const session = await requireVehicleScheduleSession();
  if (session instanceof Response) return session;
  const parsed = parseBookingPayload(await request.json().catch(() => null));
  if (!parsed.ok) return scheduleJson({ error: parsed.error }, 400);
  try {
    const booking = await createBooking(pgBookingRepository, session.userId, parsed.value);
    return scheduleJson({ booking }, 201);
  } catch (error) {
    if (error instanceof BookingError) return scheduleJson({ error: error.message }, error.status);
    console.error("Failed to save a vehicle booking:", error);
    return scheduleJson({ error: "Could not save the booking. Try again." }, 500);
  }
}
