import { NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { isSuperAdmin } from "@/lib/auth/superAdmin";
import { isPostgresBackend } from "@/lib/db/postgres";
import { getDepartments } from "@/lib/departmentSheets";
import { getUserById } from "@/lib/userSheets";
import { canAccessVehicleSchedule } from "@/lib/vehicleSchedule/core";
import type { SessionUser } from "@/types/user";

/**
 * Vehicle Schedule is for the Admin department and the Super Admin allow-list. The department is read from
 * the user's current record (not the cookie), so moving someone out of Admin takes effect at once, and it is
 * matched by name so the rule does not depend on the department's numeric id.
 */
export async function canUseVehicleSchedule(session: SessionUser): Promise<boolean> {
  if (isSuperAdmin(session)) return true;
  const [user, departments] = await Promise.all([getUserById(session.userId).catch(() => null), getDepartments()]);
  const departmentId = user?.departmentId ?? session.departmentId;
  const departmentName = departments.find((d) => d.departmentId === departmentId)?.departmentName;
  return canAccessVehicleSchedule({ superAdmin: false, departmentName });
}

const NO_STORE = { "Cache-Control": "private, no-store" };

export function scheduleJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/** Every Vehicle Schedule route: signed in, Admin department or Super Admin, and the database backend. */
export async function requireVehicleScheduleSession(): Promise<SessionUser | Response> {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  if (!(await canUseVehicleSchedule(session))) {
    return scheduleJson({ error: "Only the Admin department can use the Vehicle Schedule." }, 403);
  }
  if (!isPostgresBackend()) {
    return scheduleJson({ error: "The Vehicle Schedule needs the Supabase database, which this deployment is not using." }, 503);
  }
  return session;
}
