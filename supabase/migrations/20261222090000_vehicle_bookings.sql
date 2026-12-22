-- Vehicle Schedule (Admin Team): one row per booking of a company vehicle, replacing the schedule the Admin
-- Team posted in Messenger. Mapped in scripts/migration/schema-map.mjs (tab VehicleBookings, created by the
-- Sheets mirror on first use) and mirrored to Google Sheets like the other tables.
--
-- Times are stored as timestamptz; the app enters and shows them in Manila time. A booking ends after it
-- starts, and two bookings of the same vehicle may not overlap (a booking may start the minute another ends):
-- the app checks this first with a clear message, and the exclusion constraint below holds even when two
-- admins save at the same moment.
create extension if not exists btree_gist with schema extensions;

create table aic.vehicle_bookings (
  booking_id text not null default gen_random_uuid()::text,
  vehicle_id text not null,
  start_at timestamptz not null,
  end_at timestamptz not null,
  department_id integer,
  -- Comma-separated aic.users ids (no spaces), e.g. "u1,u2".
  assigned_user_ids text,
  purpose text not null,
  notes text,
  source_row integer,
  import_raw jsonb,
  created_by text,
  created_at timestamptz,
  updated_by text,
  updated_at timestamptz,
  primary key (booking_id),
  constraint vehicle_bookings_end_after_start check (end_at > start_at),
  constraint vehicle_bookings_no_overlap exclude using gist (vehicle_id with =, tstzrange(start_at, end_at, '[)') with &&)
);
alter table aic.vehicle_bookings add constraint vehicle_bookings_vehicle_id_fkey foreign key (vehicle_id) references aic.vehicles (vehicle_id);
alter table aic.vehicle_bookings add constraint vehicle_bookings_department_id_fkey foreign key (department_id) references aic.departments (department_id);
create index vehicle_bookings_start_at on aic.vehicle_bookings (start_at);
create index vehicle_bookings_department_id on aic.vehicle_bookings (department_id);

alter table aic.vehicle_bookings enable row level security;
create trigger audit_stamp before insert or update on aic.vehicle_bookings for each row execute function aic.audit_stamp();
create policy aic_app_all on aic.vehicle_bookings for all to aic_app using (true) with check (true);
grant select, insert, update, delete on aic.vehicle_bookings to aic_app;

-- Sheets mirror (see 20261219090000_sheets_mirror.sql).
drop trigger if exists mirror_vehicle_bookings on aic.vehicle_bookings;
create trigger mirror_vehicle_bookings after insert or update or delete on aic.vehicle_bookings
  for each row execute function aic.mirror_mark('VehicleBookings', 'booking_id');
