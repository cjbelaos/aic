/**
 * Vehicle Schedule rules shared by the server and the calendar page. No imports: the page (client), the
 * routes and the test harness all load this file.
 *
 * Times are entered and shown in Manila time (UTC+8, no daylight saving) and stored as instants (ISO UTC).
 * A booking covers [start, end): one may start the minute another ends.
 */

export const MANILA_TIME_ZONE = "Asia/Manila";
const MANILA_OFFSET = "+08:00";
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_BOOKING_DAYS = 31;
export const MAX_PURPOSE_LENGTH = 200;
export const MAX_NOTES_LENGTH = 1000;

export interface VehicleBooking {
  bookingId: string;
  vehicleId: string;
  /** ISO instant, e.g. 2026-12-22T00:00:00.000Z (8:00 AM in Manila). */
  startAt: string;
  endAt: string;
  departmentId: number | null;
  assignedUserIds: string[];
  purpose: string;
  notes: string;
  createdBy?: string;
  createdAt?: string;
  updatedBy?: string;
  updatedAt?: string;
}

/** A validated booking, ready to save. */
export interface BookingInput {
  vehicleId: string;
  startAt: string;
  endAt: string;
  departmentId: number | null;
  assignedUserIds: string[];
  purpose: string;
  notes: string;
}

/** What the page sends: Manila dates (yyyy-mm-dd) and times (HH:mm). */
export interface BookingPayload {
  vehicleId?: unknown;
  startDate?: unknown;
  startTime?: unknown;
  endDate?: unknown;
  endTime?: unknown;
  departmentId?: unknown;
  assignedUserIds?: unknown;
  purpose?: unknown;
  notes?: unknown;
}

export type ParseResult = { ok: true; value: BookingInput } | { ok: false; error: string };

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The instant (ISO UTC) of a Manila date and time, or null when either is not a real date or time. */
export function manilaInstant(date: string, time: string): string | null {
  const d = DATE_RE.exec(date);
  if (!d || !TIME_RE.test(time)) return null;
  const instant = new Date(`${date}T${time}:00${MANILA_OFFSET}`);
  if (Number.isNaN(instant.getTime())) return null;
  // Reject dates that roll over, such as 2026-02-30.
  if (manilaParts(instant.toISOString()).date !== date) return null;
  return instant.toISOString();
}

/** The Manila date (yyyy-mm-dd) and time (HH:mm) of an instant. */
export function manilaParts(iso: string): { date: string; time: string } {
  const shifted = new Date(new Date(iso).getTime() + MANILA_OFFSET_MS).toISOString();
  return { date: shifted.slice(0, 10), time: shifted.slice(11, 16) };
}

/** Adds whole days to a yyyy-mm-dd date. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Today's date in Manila. */
export function manilaToday(now: Date = new Date()): string {
  return manilaParts(now.toISOString()).date;
}

export function overlaps(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return Date.parse(aStart) < Date.parse(bEnd) && Date.parse(bStart) < Date.parse(aEnd);
}

/** The first booking of the same vehicle whose time overlaps the candidate (the candidate itself excluded). */
export function findConflict(
  bookings: readonly VehicleBooking[],
  candidate: Pick<BookingInput, "vehicleId" | "startAt" | "endAt">,
  excludeBookingId?: string,
): VehicleBooking | null {
  return bookings
    .filter((b) => b.vehicleId === candidate.vehicleId && b.bookingId !== excludeBookingId)
    .filter((b) => overlaps(b.startAt, b.endAt, candidate.startAt, candidate.endAt))
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))[0] ?? null;
}

/** Vehicles keep "active" or "inactive" (src/lib/vehicleSheets.ts); anything but inactive can be booked. */
export function isVehicleBookable(status: string | null | undefined): boolean {
  return (status ?? "").trim().toLowerCase() !== "inactive";
}

/** Only the Admin department and the Super Admin allow-list use the Vehicle Schedule. */
export function canAccessVehicleSchedule(input: { superAdmin: boolean; departmentName: string | null | undefined }): boolean {
  if (input.superAdmin) return true;
  return (input.departmentName ?? "").trim().toLowerCase().replace(/\s+/g, " ") === "admin";
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Checks what the page sent and turns Manila dates and times into instants. */
export function parseBookingPayload(body: unknown): ParseResult {
  if (!body || typeof body !== "object") return { ok: false, error: "The booking is missing." };
  const p = body as BookingPayload;
  const vehicleId = text(p.vehicleId);
  if (!vehicleId) return { ok: false, error: "Choose a vehicle." };

  const startAt = manilaInstant(text(p.startDate), text(p.startTime));
  if (!startAt) return { ok: false, error: "Enter a valid start date and time." };
  const endAt = manilaInstant(text(p.endDate), text(p.endTime));
  if (!endAt) return { ok: false, error: "Enter a valid end date and time." };
  if (Date.parse(endAt) <= Date.parse(startAt)) return { ok: false, error: "The end must be after the start." };
  if (Date.parse(endAt) - Date.parse(startAt) > MAX_BOOKING_DAYS * DAY_MS) {
    return { ok: false, error: `A booking can be at most ${MAX_BOOKING_DAYS} days long.` };
  }

  let departmentId: number | null = null;
  if (p.departmentId !== undefined && p.departmentId !== null && p.departmentId !== "") {
    const n = Number(p.departmentId);
    if (!Number.isInteger(n) || n <= 0) return { ok: false, error: "Choose a valid department." };
    departmentId = n;
  }

  if (p.assignedUserIds !== undefined && !Array.isArray(p.assignedUserIds)) return { ok: false, error: "Choose valid users." };
  const rawUsers = (p.assignedUserIds as unknown[] | undefined) ?? [];
  const assignedUserIds: string[] = [];
  for (const raw of rawUsers) {
    const id = text(raw);
    if (!id || id.includes(",")) return { ok: false, error: "Choose valid users." };
    if (!assignedUserIds.includes(id)) assignedUserIds.push(id);
  }
  if (departmentId === null && assignedUserIds.length === 0) {
    return { ok: false, error: "Assign the booking to a department or at least one user." };
  }

  const purpose = text(p.purpose);
  if (!purpose) return { ok: false, error: "Enter the purpose, for example Pick-up of purchased items." };
  if (purpose.length > MAX_PURPOSE_LENGTH) return { ok: false, error: `Keep the purpose under ${MAX_PURPOSE_LENGTH} characters.` };
  const notes = text(p.notes);
  if (notes.length > MAX_NOTES_LENGTH) return { ok: false, error: `Keep the notes under ${MAX_NOTES_LENGTH} characters.` };

  return { ok: true, value: { vehicleId, startAt, endAt, departmentId, assignedUserIds, purpose, notes } };
}

/** Stored form of the assigned users (comma-separated ids). */
export function encodeUserIds(ids: readonly string[]): string {
  return ids.join(",");
}

export function decodeUserIds(value: string | null | undefined): string[] {
  return (value ?? "").split(",").map((id) => id.trim()).filter(Boolean);
}

/** The instants that bound one Manila day: [start, end). */
export function manilaDayRange(date: string): { from: string; to: string } {
  return { from: new Date(`${date}T00:00:00${MANILA_OFFSET}`).toISOString(), to: new Date(`${addDays(date, 1)}T00:00:00${MANILA_OFFSET}`).toISOString() };
}

/** Bookings that touch a Manila day, earliest first (a booking that runs over several days shows on each). */
export function bookingsOnDay(bookings: readonly VehicleBooking[], date: string): VehicleBooking[] {
  const { from, to } = manilaDayRange(date);
  return bookings
    .filter((b) => overlaps(b.startAt, b.endAt, from, to))
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt) || a.vehicleId.localeCompare(b.vehicleId));
}

/** The weeks (Sunday first) that show a month, as yyyy-mm-dd dates, including the days of the next and previous months that fill them. */
export function monthGrid(yearMonth: string): string[][] {
  if (!isYearMonth(yearMonth)) throw new Error(`Invalid month: ${yearMonth}`);
  const first = `${yearMonth}-01`;
  const weekday = new Date(`${first}T00:00:00Z`).getUTCDay();
  const start = addDays(first, -weekday);
  const nextMonth = shiftMonth(yearMonth, 1);
  const weeks: string[][] = [];
  for (let cursor = start; cursor < `${nextMonth}-01` || weeks.length === 0; ) {
    const week: string[] = [];
    for (let i = 0; i < 7; i++) {
      week.push(cursor);
      cursor = addDays(cursor, 1);
    }
    weeks.push(week);
  }
  return weeks;
}

/** A yyyy-mm month with a real month number (01 to 12). */
export function isYearMonth(value: string): boolean {
  const m = /^(\d{4})-(\d{2})$/.exec(value);
  return !!m && Number(m[2]) >= 1 && Number(m[2]) <= 12;
}

/**
 * Keeps only the newest of several overlapping loads: begin() returns a ticket, and isLatest(ticket) is false
 * once a newer load has begun, so an older response that arrives last is dropped instead of shown.
 */
export function latestOnly(): { begin(): number; isLatest(ticket: number): boolean } {
  let newest = 0;
  return { begin: () => ++newest, isLatest: (ticket) => ticket === newest };
}

export function shiftMonth(yearMonth: string, delta: number): string {
  if (!isYearMonth(yearMonth)) throw new Error(`Invalid month: ${yearMonth}`);
  const [y, m] = yearMonth.split("-").map(Number);
  const index = y * 12 + (m - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Whether a yyyy-mm-dd range is a sensible window to list (at most about three months). */
export function parseListRange(from: string | null, to: string | null): { from: string; to: string } | null {
  if (!from || !to || !DATE_RE.test(from) || !DATE_RE.test(to)) return null;
  if (!manilaInstant(from, "00:00") || !manilaInstant(to, "00:00")) return null;
  if (to < from) return null;
  if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS > 100) return null;
  return { from: manilaDayRange(from).from, to: manilaDayRange(to).to };
}

const timeFormat = new Intl.DateTimeFormat("en-PH", { timeZone: MANILA_TIME_ZONE, hour: "numeric", minute: "2-digit", hour12: true });
const dayFormat = new Intl.DateTimeFormat("en-PH", { timeZone: MANILA_TIME_ZONE, weekday: "short", month: "short", day: "numeric" });

export function formatManilaTime(iso: string): string {
  return timeFormat.format(new Date(iso));
}

export function formatManilaDay(iso: string): string {
  return dayFormat.format(new Date(iso));
}

/** "Tue, Dec 22, 8:00 AM to 5:00 PM", or with both days when it runs past one day. */
export function formatBookingRange(startAt: string, endAt: string): string {
  const sameDay = manilaParts(startAt).date === manilaParts(endAt).date;
  return sameDay
    ? `${formatManilaDay(startAt)}, ${formatManilaTime(startAt)} to ${formatManilaTime(endAt)}`
    : `${formatManilaDay(startAt)}, ${formatManilaTime(startAt)} to ${formatManilaDay(endAt)}, ${formatManilaTime(endAt)}`;
}

/** The message shown when a booking overlaps another one of the same vehicle. */
export function conflictMessage(vehicleLabel: string, conflict: Pick<VehicleBooking, "startAt" | "endAt" | "purpose">): string {
  return `${vehicleLabel} is already booked ${formatBookingRange(conflict.startAt, conflict.endAt)} (${conflict.purpose}). Choose another time or vehicle.`;
}
