"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CalendarPlus, ChevronLeft, ChevronRight, Loader2, Pencil, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog";
import { DatePickerInput } from "@/components/ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FilterMultiSelect } from "@/components/ui/filter-multi-select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageLoader } from "@/components/ui/logo-loader";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  addDays,
  bookingsOnDay,
  formatBookingRange,
  formatManilaTime,
  latestOnly,
  manilaParts,
  manilaToday,
  monthGrid,
  shiftMonth,
  type VehicleBooking,
} from "@/lib/vehicleSchedule/core";

interface VehicleOption { vehicleId: string; makeAndModel: string; licensePlate: string; status: string }
interface DepartmentOption { departmentId: number; departmentName: string }
interface UserOption { userId: string; fullName: string; departmentId: number; active: boolean }
interface ScheduleData { bookings: VehicleBooking[]; vehicles: VehicleOption[]; departments: DepartmentOption[]; users: UserOption[] }

interface FormState {
  vehicleId: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  departmentId: string;
  assignedUserIds: string[];
  purpose: string;
  notes: string;
}

const NO_DEPARTMENT = "none";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TINTS = [
  "bg-tint-blue text-tint-blue-foreground",
  "bg-tint-green text-tint-green-foreground",
  "bg-tint-amber text-tint-amber-foreground",
  "bg-tint-sky text-tint-sky-foreground",
  "bg-tint-slate text-tint-slate-foreground",
];

const monthTitle = (yearMonth: string) =>
  new Date(`${yearMonth}-01T00:00:00Z`).toLocaleDateString("en-PH", { month: "long", year: "numeric", timeZone: "UTC" });
const dayTitle = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-PH", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

function emptyForm(date: string): FormState {
  return { vehicleId: "", startDate: date, startTime: "08:00", endDate: date, endTime: "17:00", departmentId: NO_DEPARTMENT, assignedUserIds: [], purpose: "", notes: "" };
}

function formFrom(booking: VehicleBooking): FormState {
  const start = manilaParts(booking.startAt);
  const end = manilaParts(booking.endAt);
  return {
    vehicleId: booking.vehicleId,
    startDate: start.date, startTime: start.time, endDate: end.date, endTime: end.time,
    departmentId: booking.departmentId ? String(booking.departmentId) : NO_DEPARTMENT,
    assignedUserIds: booking.assignedUserIds,
    purpose: booking.purpose,
    notes: booking.notes,
  };
}

export default function VehicleSchedulePage() {
  const today = manilaToday();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [selectedDate, setSelectedDate] = useState(today);
  // Each load is tagged with the range it asked for, so the grid never shows another month's bookings.
  const [loaded, setLoaded] = useState<{ range: string; data: ScheduleData } | null>(null);
  const [failedRange, setFailedRange] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loads = useRef(latestOnly());
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<VehicleBooking | null>(null);
  const [form, setForm] = useState<FormState>(() => emptyForm(today));
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<VehicleBooking | null>(null);

  const weeks = useMemo(() => monthGrid(month), [month]);
  const gridFrom = weeks[0][0];
  const gridTo = weeks[weeks.length - 1][6];

  const range = `${gridFrom}_${gridTo}`;
  const load = useCallback(async () => {
    // Switching months quickly starts overlapping loads; only the newest one may update the page.
    const ticket = loads.current.begin();
    setLoading(true);
    setFailedRange(null);
    try {
      const res = await fetch(`/api/vehicle-schedule?from=${gridFrom}&to=${gridTo}`, { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!loads.current.isLatest(ticket)) return;
      if ((res.status === 403 || res.status === 503) && typeof body.error === "string") { setBlocked(body.error); return; }
      if (!res.ok) throw new Error(body.error ?? "load");
      setLoaded({ range: `${gridFrom}_${gridTo}`, data: body as ScheduleData });
    } catch {
      if (!loads.current.isLatest(ticket)) return;
      setFailedRange(`${gridFrom}_${gridTo}`);
      toast.error("Could not load the vehicle schedule. Try again.");
    } finally {
      if (loads.current.isLatest(ticket)) setLoading(false);
    }
  }, [gridFrom, gridTo]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  // The vehicles, departments and users stay usable while a new month loads; the bookings only when they match it.
  const data = loaded?.data ?? null;
  const bookingsReady = loaded?.range === range;
  const vehicles = useMemo(() => new Map((data?.vehicles ?? []).map((v) => [v.vehicleId, v])), [data]);
  const departments = useMemo(() => new Map((data?.departments ?? []).map((d) => [d.departmentId, d.departmentName])), [data]);
  const users = useMemo(() => new Map((data?.users ?? []).map((u) => [u.userId, u])), [data]);
  const tintFor = useCallback((vehicleId: string) => {
    const index = (data?.vehicles ?? []).findIndex((v) => v.vehicleId === vehicleId);
    return TINTS[(index < 0 ? 0 : index) % TINTS.length];
  }, [data]);

  const vehicleName = (vehicleId: string) => vehicles.get(vehicleId)?.makeAndModel ?? vehicleId;
  const assignedTo = (booking: VehicleBooking) => {
    const parts: string[] = [];
    if (booking.departmentId) parts.push(departments.get(booking.departmentId) ?? `Department ${booking.departmentId}`);
    parts.push(...booking.assignedUserIds.map((id) => users.get(id)?.fullName ?? "Unknown user"));
    return parts.join(", ");
  };

  const bookings = bookingsReady ? data?.bookings ?? [] : [];
  const dayBookings = bookingsOnDay(bookings, selectedDate);

  function openCreate(date: string) {
    setEditing(null);
    setForm(emptyForm(date));
    setFormError("");
    setDialogOpen(true);
  }

  function openEdit(booking: VehicleBooking) {
    setEditing(booking);
    setForm(formFrom(booking));
    setFormError("");
    setDialogOpen(true);
  }

  async function save() {
    setSaving(true);
    setFormError("");
    try {
      const payload = { ...form, departmentId: form.departmentId === NO_DEPARTMENT ? null : Number(form.departmentId) };
      const res = await fetch(editing ? `/api/vehicle-schedule/${encodeURIComponent(editing.bookingId)}` : "/api/vehicle-schedule", {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setFormError(body.error ?? "Could not save the booking. Try again."); return; }
      toast.success(editing ? "Booking updated." : "Vehicle booked.");
      setDialogOpen(false);
      setSelectedDate(form.startDate);
      if (form.startDate.slice(0, 7) !== month) setMonth(form.startDate.slice(0, 7));
      else void load();
    } catch {
      setFormError("Could not reach the server. Nothing was saved.");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!deleteTarget) return;
    try {
      const res = await fetch(`/api/vehicle-schedule/${encodeURIComponent(deleteTarget.bookingId)}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) toast.error(body.error ?? "Could not delete the booking.");
      else toast.success("Booking deleted.");
      void load();
    } catch {
      toast.error("Could not reach the server. Nothing was deleted.");
    } finally {
      setDeleteTarget(null);
    }
  }

  function goToMonth(next: string) {
    setMonth(next);
    setSelectedDate(next === today.slice(0, 7) ? today : `${next}-01`);
  }

  if (blocked) {
    return (
      <Card>
        <CardContent className="space-y-3 py-10 text-center text-sm text-muted-foreground">
          <p>{blocked}</p>
          <Button variant="outline" onClick={() => { setBlocked(null); void load(); }}>Try again</Button>
        </CardContent>
      </Card>
    );
  }
  if (!data && loading) return <PageLoader label="Loading the vehicle schedule…" />;

  const selectableVehicles = (data?.vehicles ?? []).filter((v) => v.status !== "inactive" || v.vehicleId === editing?.vehicleId);
  const userOptions = (data?.users ?? [])
    .filter((u) => u.active || form.assignedUserIds.includes(u.userId))
    .map((u) => ({ value: u.userId, label: `${u.fullName}${u.departmentId && departments.get(u.departmentId) ? ` (${departments.get(u.departmentId)})` : ""}` }))
    .sort((a, b) => a.label.localeCompare(b.label));

  return (
    <>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" aria-label="Previous month" onClick={() => goToMonth(shiftMonth(month, -1))}><ChevronLeft /></Button>
            <Button variant="outline" size="icon" aria-label="Next month" onClick={() => goToMonth(shiftMonth(month, 1))}><ChevronRight /></Button>
            <Button variant="outline" onClick={() => goToMonth(today.slice(0, 7))}>Today</Button>
          </div>
          <h2 className="text-base font-semibold" aria-live="polite">{monthTitle(month)}</h2>
          {loading && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" />}
          <Button className="ml-auto" onClick={() => openCreate(selectedDate)}><CalendarPlus className="mr-1 size-4" />Book a vehicle</Button>
        </div>

        {failedRange === range && (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive">
            The bookings for {monthTitle(month)} didn&apos;t load, so the calendar may look emptier than it is.
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => void load()}>Try again</Button>
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <Card className="overflow-hidden p-0">
            <div role="grid" aria-label={`Vehicle bookings, ${monthTitle(month)}`}>
              <div role="row" className="grid grid-cols-7 border-b bg-muted/50">
                {WEEKDAYS.map((day) => <div key={day} role="columnheader" className="px-1 py-2 text-center text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{day}</div>)}
              </div>
              {weeks.map((week) => (
                <div key={week[0]} role="row" className="grid grid-cols-7 border-b last:border-b-0">
                  {week.map((date) => {
                    const items = bookingsOnDay(bookings, date);
                    const inMonth = date.startsWith(month);
                    const selected = date === selectedDate;
                    return (
                      <button
                        key={date}
                        type="button"
                        role="gridcell"
                        aria-selected={selected}
                        aria-label={`${dayTitle(date)}, ${items.length ? `${items.length} booking${items.length === 1 ? "" : "s"}` : "no bookings"}`}
                        onClick={() => setSelectedDate(date)}
                        onDoubleClick={() => openCreate(date)}
                        className={cn(
                          "flex min-h-16 flex-col items-stretch gap-1 border-r p-1 text-left align-top transition-colors last:border-r-0 hover:bg-accent focus-visible:relative focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-28 md:p-1.5",
                          !inMonth && "bg-muted/30 text-muted-foreground",
                          selected && "bg-accent",
                        )}
                      >
                        <span className={cn("flex size-6 items-center justify-center rounded-full text-xs tabular-nums", date === today && "bg-primary font-semibold text-primary-foreground")}>
                          {Number(date.slice(8))}
                        </span>
                        {/* Phone: one dot per booking (up to 3). PC: a line per booking. */}
                        {items.length > 0 && (
                          <span className="flex flex-wrap gap-0.5 md:hidden" aria-hidden="true">
                            {items.slice(0, 3).map((b) => <span key={b.bookingId} className={cn("size-1.5 rounded-full", tintFor(b.vehicleId), "bg-current")} />)}
                            {items.length > 3 && <span className="text-[9px] leading-none">+{items.length - 3}</span>}
                          </span>
                        )}
                        <span className="hidden flex-col gap-0.5 md:flex" aria-hidden="true">
                          {items.slice(0, 3).map((b) => (
                            <span key={b.bookingId} className={cn("truncate rounded-md px-1.5 py-0.5 text-[10px] font-medium", tintFor(b.vehicleId))}>
                              {manilaParts(b.startAt).date === date ? `${formatManilaTime(b.startAt)} ` : ""}{vehicleName(b.vehicleId)}
                            </span>
                          ))}
                          {items.length > 3 && <span className="px-1 text-[10px] text-muted-foreground">+{items.length - 3} more</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-0">
            <CardContent className="space-y-3 p-4">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-semibold">{dayTitle(selectedDate)}</h3>
                <Button size="sm" variant="outline" onClick={() => openCreate(selectedDate)}><CalendarPlus className="mr-1 size-4" />Add</Button>
              </div>
              {!bookingsReady ? (
                <p className="text-sm text-muted-foreground">{failedRange === range ? "Bookings didn't load." : "Loading bookings…"}</p>
              ) : dayBookings.length === 0 ? (
                <p className="text-sm text-muted-foreground">No vehicle is booked on this day.</p>
              ) : (
                <ul className="space-y-2">
                  {dayBookings.map((b) => {
                    const vehicle = vehicles.get(b.vehicleId);
                    const assigned = assignedTo(b);
                    return (
                      <li key={b.bookingId} className="rounded-lg border p-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <p className="flex flex-wrap items-center gap-1.5 font-semibold">
                              <span className={cn("rounded-md px-1.5 py-0.5 text-xs", tintFor(b.vehicleId))}>{vehicleName(b.vehicleId)}</span>
                              {vehicle?.licensePlate && <span className="text-xs uppercase text-muted-foreground tabular-nums">{vehicle.licensePlate}</span>}
                              {vehicle?.status === "inactive" && <Badge variant="secondary">Inactive</Badge>}
                            </p>
                            <p className="text-xs tabular-nums">{formatBookingRange(b.startAt, b.endAt)}</p>
                            <p className="text-sm">{b.purpose}</p>
                            {assigned && <p className="text-xs text-muted-foreground">Assigned to {assigned}</p>}
                            {b.notes && <p className="whitespace-pre-wrap text-xs text-muted-foreground">{b.notes}</p>}
                          </div>
                          <div className="flex shrink-0 gap-1">
                            <Button size="icon" variant="ghost" aria-label={`Edit booking of ${vehicleName(b.vehicleId)}`} onClick={() => openEdit(b)}><Pencil /></Button>
                            <Button size="icon" variant="ghost" aria-label={`Delete booking of ${vehicleName(b.vehicleId)}`} onClick={() => setDeleteTarget(b)}><Trash2 /></Button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="border-t pt-3 text-xs text-muted-foreground">
                Please return borrowed vehicles clean and in good order, with all tools, materials and personal belongings removed.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={dialogOpen} onOpenChange={(open) => { if (!saving) setDialogOpen(open); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit booking" : "Book a vehicle"}</DialogTitle>
            <DialogDescription>Times are in Philippine time. A vehicle can&apos;t have two bookings at the same time.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-1">
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
            <div className="space-y-1.5">
              <Label htmlFor="vs-vehicle">Vehicle <span className="text-destructive">*</span></Label>
              <Select value={form.vehicleId} onValueChange={(vehicleId) => setForm((f) => ({ ...f, vehicleId }))} disabled={saving}>
                <SelectTrigger id="vs-vehicle" className="w-full"><SelectValue placeholder="Choose a vehicle" /></SelectTrigger>
                <SelectContent>
                  {selectableVehicles.map((v) => (
                    <SelectItem key={v.vehicleId} value={v.vehicleId}>
                      {v.makeAndModel}{v.licensePlate ? ` (${v.licensePlate})` : ""}{v.status === "inactive" ? " - Inactive" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectableVehicles.length === 0 && <p className="text-xs text-muted-foreground">No active vehicles. Add one on the Vehicles page.</p>}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Start <span className="text-destructive">*</span></Label>
                <div className="flex gap-2">
                  <DatePickerInput value={form.startDate} disabled={saving} aria-label="Start date"
                    onChange={(startDate) => setForm((f) => ({ ...f, startDate, endDate: f.endDate < startDate ? startDate : f.endDate }))} />
                  <Input type="time" aria-label="Start time" className="w-32 shrink-0" value={form.startTime} disabled={saving}
                    onChange={(e) => setForm((f) => ({ ...f, startTime: e.target.value }))} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>End <span className="text-destructive">*</span></Label>
                <div className="flex gap-2">
                  <DatePickerInput value={form.endDate} min={form.startDate} disabled={saving} aria-label="End date"
                    onChange={(endDate) => setForm((f) => ({ ...f, endDate }))} />
                  <Input type="time" aria-label="End time" className="w-32 shrink-0" value={form.endTime} disabled={saving}
                    onChange={(e) => setForm((f) => ({ ...f, endTime: e.target.value }))} />
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button type="button" size="sm" variant="outline" disabled={saving}
                onClick={() => setForm((f) => ({ ...f, startTime: "08:00", endDate: f.startDate, endTime: "17:00" }))}>Whole day (8 AM to 5 PM)</Button>
              <Button type="button" size="sm" variant="outline" disabled={saving}
                onClick={() => setForm((f) => ({ ...f, endDate: addDays(f.endDate, 1) }))}>Add a day</Button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="vs-department">Department</Label>
                <Select value={form.departmentId} onValueChange={(departmentId) => setForm((f) => ({ ...f, departmentId }))} disabled={saving}>
                  <SelectTrigger id="vs-department" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_DEPARTMENT}>No department</SelectItem>
                    {(data?.departments ?? []).map((d) => <SelectItem key={d.departmentId} value={String(d.departmentId)}>{d.departmentName}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Users</Label>
                <FilterMultiSelect label="Users" emptyLabel="Choose users" values={form.assignedUserIds} options={userOptions}
                  onChange={(assignedUserIds) => setForm((f) => ({ ...f, assignedUserIds }))} />
              </div>
            </div>
            <p className="-mt-2 text-xs text-muted-foreground">Choose a department, users, or both.</p>
            <div className="space-y-1.5">
              <Label htmlFor="vs-purpose">Purpose <span className="text-destructive">*</span></Label>
              <Input id="vs-purpose" value={form.purpose} maxLength={200} disabled={saving} placeholder="e.g., Installation in Silang and Bacoor"
                onChange={(e) => setForm((f) => ({ ...f, purpose: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vs-notes">Notes</Label>
              <Textarea id="vs-notes" value={form.notes} maxLength={1000} disabled={saving} rows={3}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={saving}>Cancel</Button>
            <Button onClick={() => void save()} disabled={saving}>
              {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
              {editing ? "Save changes" : "Book vehicle"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={!!deleteTarget}
        description={deleteTarget ? `Delete the booking of ${vehicleName(deleteTarget.vehicleId)} on ${formatBookingRange(deleteTarget.startAt, deleteTarget.endAt)}? This cannot be undone.` : ""}
        onConfirm={remove}
        onClose={() => setDeleteTarget(null)}
      />
    </>
  );
}
