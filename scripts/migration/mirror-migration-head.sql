-- Sheets mirror (plan 2026-12-18-sheets-mirror Task 2): capture every changed key in the save's own
-- transaction, so a rolled-back save leaves no note and no code path can bypass the capture.
create table aic.mirror_dirty (
  tab text not null,
  key text not null,
  changed_at timestamptz not null default now(),
  primary key (tab, key)
);
create table aic.mirror_rows (
  tab text not null,
  key text not null,
  row_number integer not null,
  primary key (tab, key)
);
create index mirror_rows_by_row on aic.mirror_rows (tab, row_number);
create table aic.mirror_state (
  tab text primary key,
  last_sync_at timestamptz,
  last_error text,
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  last_reconcile_at timestamptz,
  last_reconcile jsonb
);
alter table aic.mirror_dirty enable row level security;
alter table aic.mirror_rows enable row level security;
alter table aic.mirror_state enable row level security;
create policy aic_app_all on aic.mirror_dirty for all to aic_app using (true) with check (true);
create policy aic_app_all on aic.mirror_rows for all to aic_app using (true) with check (true);
create policy aic_app_all on aic.mirror_state for all to aic_app using (true) with check (true);
grant select, insert, update, delete on aic.mirror_dirty, aic.mirror_rows, aic.mirror_state to aic_app;

-- Marks the changed record (both keys when the key itself changes). Arguments: tab name, key column.
create function aic.mirror_mark() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  k_old text;
  k_new text;
begin
  if tg_op in ('UPDATE', 'DELETE') then k_old := to_jsonb(old) ->> tg_argv[1]; end if;
  if tg_op in ('INSERT', 'UPDATE') then k_new := to_jsonb(new) ->> tg_argv[1]; end if;
  if k_old is not null then
    insert into aic.mirror_dirty (tab, key) values (tg_argv[0], k_old)
      on conflict (tab, key) do update set changed_at = now();
  end if;
  if k_new is not null and k_new is distinct from k_old then
    insert into aic.mirror_dirty (tab, key) values (tg_argv[0], k_new)
      on conflict (tab, key) do update set changed_at = now();
  end if;
  return null;
end $$;
