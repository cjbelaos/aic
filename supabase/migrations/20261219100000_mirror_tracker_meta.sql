-- What the Sheets mirror last wrote to the trackers (replaces the trackerSync note the Sheets build kept in
-- the invoice's own row): kept apart so recording it never changes an invoice's updated_by or updated_at.
create table aic.mirror_tracker_meta (
  kind text not null,
  key text not null,
  meta jsonb not null,
  primary key (kind, key)
);
alter table aic.mirror_tracker_meta enable row level security;
create policy aic_app_all on aic.mirror_tracker_meta for all to aic_app using (true) with check (true);
grant select, insert, update, delete on aic.mirror_tracker_meta to aic_app;
