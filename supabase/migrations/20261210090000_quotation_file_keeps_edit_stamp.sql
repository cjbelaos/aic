-- Attaching a PDF to a quotation is not an edit: the app compares updated_at to detect
-- concurrent changes, so a file_link-only update keeps the previous edit stamp.
-- Named zz_ so it runs after the audit_stamp trigger.
create or replace function aic.keep_quotation_edit_stamp() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.file_link is distinct from old.file_link
     and (to_jsonb(new) - array['file_link', 'updated_at', 'updated_by'])
       = (to_jsonb(old) - array['file_link', 'updated_at', 'updated_by']) then
    new.updated_at := old.updated_at;
    new.updated_by := old.updated_by;
  end if;
  return new;
end $$;

drop trigger if exists zz_keep_edit_stamp on aic.quotations;
create trigger zz_keep_edit_stamp before update on aic.quotations for each row execute function aic.keep_quotation_edit_stamp();
