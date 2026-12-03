-- Audit trail for inactive-product replacement (added on main 2026-11-28; Sheets tabs ProductReplacements
-- and ProductReplacementRows). Mapped in scripts/migration/schema-map.mjs.
create table aic.product_replacements (
  replacement_id text not null,
  from_product_id text,
  to_product_id text,
  actor text,
  started_at timestamptz,
  finished_at timestamptz,
  status text,
  error text,
  source_row integer,
  import_raw jsonb,
  created_by text,
  created_at timestamptz,
  updated_by text,
  updated_at timestamptz,
  primary key (replacement_id)
);
create table aic.product_replacement_rows (
  id bigint generated always as identity primary key,
  line_no integer not null,
  replacement_id text,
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
alter table aic.product_replacements enable row level security;
create trigger audit_stamp before insert or update on aic.product_replacements for each row execute function aic.audit_stamp();
alter table aic.product_replacement_rows enable row level security;
create trigger audit_stamp before insert or update on aic.product_replacement_rows for each row execute function aic.audit_stamp();
create policy aic_app_all on aic.product_replacements for all to aic_app using (true) with check (true);
create policy aic_app_all on aic.product_replacement_rows for all to aic_app using (true) with check (true);
grant select, insert, update, delete on aic.product_replacements, aic.product_replacement_rows to aic_app;
