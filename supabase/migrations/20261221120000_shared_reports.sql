-- Expense Analytics shared reports (plan C): one row per no-login link. Only the SHA-256 digest of the
-- token is stored. Not mirrored to Sheets on purpose: it holds snapshots and access data.
create table aic.shared_reports (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  mode text not null check (mode in ('SNAPSHOT', 'LIVE', 'EXECUTIVE')),
  token_digest text not null unique,
  settings jsonb not null,
  creator_id text not null,
  expires_at timestamptz,
  revoked_at timestamptz,
  snapshot jsonb,
  view_count integer not null default 0,
  first_viewed_at timestamptz,
  last_viewed_at timestamptz,
  source_row integer,
  import_raw jsonb,
  created_by text,
  created_at timestamptz,
  updated_by text,
  updated_at timestamptz
);
create index shared_reports_creator on aic.shared_reports (creator_id);
alter table aic.shared_reports enable row level security;
create trigger audit_stamp before insert or update on aic.shared_reports for each row execute function aic.audit_stamp();
create policy aic_app_all on aic.shared_reports for all to aic_app using (true) with check (true);
grant select, insert, update, delete on aic.shared_reports to aic_app;
