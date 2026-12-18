-- Sheets mirror, final review fixes: (1) the importer's inserts no longer queue every record (they fire the
-- trigger, so a re-import used to queue the whole database); (2) a trigger can also queue the tracker document
-- the row belongs to, at save time, including when a child row is deleted on its own; (3) the key note uses
-- the statement clock so two saves in one transaction-start microsecond cannot be confused.
create or replace function aic.mirror_mark() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  k_old text; k_new text; q_old text; q_new text;
begin
  -- Same bypass as the audit stamp: the import role (not the app role) loads data with aic.importing = 'on'.
  if current_setting('aic.importing', true) = 'on' and not pg_has_role(session_user, 'aic_app', 'USAGE') then return null; end if;
  if tg_op in ('UPDATE', 'DELETE') then k_old := to_jsonb(old) ->> tg_argv[1]; end if;
  if tg_op in ('INSERT', 'UPDATE') then k_new := to_jsonb(new) ->> tg_argv[1]; end if;
  if k_old is not null then
    insert into aic.mirror_dirty (tab, key, changed_at) values (tg_argv[0], k_old, clock_timestamp())
      on conflict (tab, key) do update set changed_at = clock_timestamp();
  end if;
  if k_new is not null and k_new is distinct from k_old then
    insert into aic.mirror_dirty (tab, key, changed_at) values (tg_argv[0], k_new, clock_timestamp())
      on conflict (tab, key) do update set changed_at = clock_timestamp();
  end if;
  if tg_nargs >= 4 then
    if tg_op in ('UPDATE', 'DELETE') then q_old := to_jsonb(old) ->> tg_argv[3]; end if;
    if tg_op in ('INSERT', 'UPDATE') then q_new := to_jsonb(new) ->> tg_argv[3]; end if;
    if q_old is not null then
      insert into aic.mirror_dirty (tab, key, changed_at) values (tg_argv[2], q_old, clock_timestamp())
        on conflict (tab, key) do update set changed_at = clock_timestamp();
    end if;
    if q_new is not null and q_new is distinct from q_old then
      insert into aic.mirror_dirty (tab, key, changed_at) values (tg_argv[2], q_new, clock_timestamp())
        on conflict (tab, key) do update set changed_at = clock_timestamp();
    end if;
  end if;
  return null;
end $$;
