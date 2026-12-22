import { requireAuthenticatedSession } from "@/lib/auth/session";
import { canUseVehicleSchedule, scheduleJson } from "@/lib/vehicleSchedule/access";

/** GET /api/vehicle-schedule/access — whether the menu shows the Vehicle Schedule (Admin department or Super Admin). */
export async function GET() {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  try {
    return scheduleJson({ canAccess: await canUseVehicleSchedule(session) });
  } catch {
    return scheduleJson({ canAccess: false });
  }
}
