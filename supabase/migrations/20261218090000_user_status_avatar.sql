-- Users columns added on main (2026-12-16/17): Users!O status ("INACTIVE" = deactivated, empty = active)
-- and Users!P avatar (Drive file id of the profile picture). Mapped in scripts/migration/schema-map.mjs.
alter table aic.users
  add column status text,
  add column avatar text;
