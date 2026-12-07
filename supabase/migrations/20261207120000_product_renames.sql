-- Audit trail for bulk product rename (Sheets tabs ProductRenames and ProductRenameRows).
-- Mapped in scripts/migration/schema-map.mjs. Modelled on 20261201054515_product_replacements.sql.
create table aic.product_renames (
  rename_id text not null,
  actor text,
  started_at timestamptz,
  finished_at timestamptz,
  status text,
  product_count integer,
  error text,
  source_row integer,
  import_raw jsonb,
  created_by text,
  created_at timestamptz,
  updated_by text,
  updated_at timestamptz,
  primary key (rename_id)
);
create table aic.product_rename_rows (
  id bigint generated always as identity primary key,
  line_no integer not null,
  rename_id text,
  sheet_name text,
  row_number integer,
  column_name text,
  old_value text,
  new_value text,
  applied_at timestamptz,
  source_row integer,
  import_raw jsonb,
  created_by text,
  created_at timestamptz,
  updated_by text,
  updated_at timestamptz
);
alter table aic.product_renames enable row level security;
create trigger audit_stamp before insert or update on aic.product_renames for each row execute function aic.audit_stamp();
alter table aic.product_rename_rows enable row level security;
create trigger audit_stamp before insert or update on aic.product_rename_rows for each row execute function aic.audit_stamp();
create policy aic_app_all on aic.product_renames for all to aic_app using (true) with check (true);
create policy aic_app_all on aic.product_rename_rows for all to aic_app using (true) with check (true);
grant select, insert, update, delete on aic.product_renames, aic.product_rename_rows to aic_app;
