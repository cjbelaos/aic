-- Read cache versions (Supabase egress, Dec 2026). The app reads many tables whole on every screen; on the free
-- plan every byte sent to the app counts against the 5.5 GB monthly egress. src/lib/db/readCache.ts keeps a copy of
-- each read in the server's memory and reuses it while the table's version below is unchanged, so an unchanged
-- table costs one tiny version lookup instead of a full read.
--
-- Rule: every committed change to a covered table gives it a version no reader has seen before (a new sequence
-- value), so a cached read can never be served after the table changed. A table with no row here is never cached,
-- which keeps a table added later without this trigger safe (it is read fresh until a migration covers it).
create sequence aic.table_version_seq;

create table aic.table_versions (
  table_name text primary key,
  version bigint not null,
  changed_at timestamptz not null default now()
);
alter table aic.table_versions enable row level security;
create policy aic_app_read on aic.table_versions for select to aic_app using (true);
grant select on aic.table_versions to aic_app;

-- Gives the changed table a new version. Fired once per table per transaction, at commit (deferred), so the row
-- lock on table_versions is held only for the moment the transaction commits.
create function aic.table_version_bump() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  flag text := 'aic.tv_' || tg_table_name;
begin
  if tg_op <> 'TRUNCATE' and coalesce(current_setting(flag, true), '') = '1' then return null; end if;
  if tg_op <> 'TRUNCATE' then perform set_config(flag, '1', true); end if;
  insert into aic.table_versions (table_name, version) values (tg_table_name, nextval('aic.table_version_seq'))
    on conflict (table_name) do update set version = excluded.version, changed_at = now();
  return null;
end $$;

-- Cover every table in the schema except the cache's own table and the Sheets mirror's bookkeeping (written by the
-- mirror on every cycle and never read through the cache).
do $$
declare
  t text;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'aic' and c.relkind = 'r'
      and c.relname not in ('table_versions', 'mirror_dirty', 'mirror_rows', 'mirror_state')
    order by c.relname
  loop
    execute format('drop trigger if exists table_version on aic.%I', t);
    execute format('create constraint trigger table_version after insert or update or delete on aic.%I deferrable initially deferred for each row execute function aic.table_version_bump()', t);
    execute format('drop trigger if exists table_version_truncate on aic.%I', t);
    execute format('create trigger table_version_truncate after truncate on aic.%I for each statement execute function aic.table_version_bump()', t);
    insert into aic.table_versions (table_name, version) values (t, nextval('aic.table_version_seq'))
      on conflict (table_name) do nothing;
  end loop;
end $$;
