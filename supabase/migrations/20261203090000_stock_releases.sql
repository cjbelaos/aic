-- Stock releases (added on main 2026-12-02; Sheets tab StockReleases). Header rows only: a release's
-- lines are its stock_movements rows (source_type RELEASE). Mapped in scripts/migration/schema-map.mjs.
create table aic.stock_releases (
  release_id text not null,
  release_no text,
  release_date date,
  warehouse_id text,
  technician_user_id text,
  technician_name text,
  purpose text,
  company_id text,
  dr_number integer,
  note text,
  status text,
  source_row integer,
  import_raw jsonb,
  created_by text,
  created_at timestamptz,
  updated_by text,
  updated_at timestamptz,
  primary key (release_id),
  unique (release_no)
);
alter table aic.stock_releases enable row level security;
create trigger audit_stamp before insert or update on aic.stock_releases for each row execute function aic.audit_stamp();
create policy aic_app_all on aic.stock_releases for all to aic_app using (true) with check (true);
grant select, insert, update, delete on aic.stock_releases to aic_app;
