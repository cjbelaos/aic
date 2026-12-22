import type { NextRequest } from "next/server";
import { requireVehicleScheduleSession, scheduleJson } from "@/lib/vehicleSchedule/access";
import { parseBookingPayload } from "@/lib/vehicleSchedule/core";
import { pgBookingRepository } from "@/lib/vehicleSchedule/pgRepository";
import { BookingError, deleteBooking, updateBooking } from "@/lib/vehicleSchedule/service";

type Params = { params: Promise<{ id: string }> };

/** PUT /api/vehicle-schedule/:id — changes a booking; refuses an overlap with another booking of the vehicle. */
export async function PUT(request: NextRequest, { params }: Params) {
  const session = await requireVehicleScheduleSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  const parsed = parseBookingPayload(await request.json().catch(() => null));
  if (!parsed.ok) return scheduleJson({ error: parsed.error }, 400);
  try {
    const booking = await updateBooking(pgBookingRepository, session.userId, id, parsed.value);
    return scheduleJson({ booking });
  } catch (error) {
    if (error instanceof BookingError) return scheduleJson({ error: error.message }, error.status);
    console.error(`Failed to update vehicle booking ${id}:`, error);
    return scheduleJson({ error: "Could not save the booking. Try again." }, 500);
  }
}

/** DELETE /api/vehicle-schedule/:id */
export async function DELETE(_request: NextRequest, { params }: Params) {
  const session = await requireVehicleScheduleSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  try {
    await deleteBooking(pgBookingRepository, session.userId, id);
    return scheduleJson({ success: true });
  } catch (error) {
    if (error instanceof BookingError) return scheduleJson({ error: error.message }, error.status);
    console.error(`Failed to delete vehicle booking ${id}:`, error);
    return scheduleJson({ error: "Could not delete the booking. Try again." }, 500);
  }
}
