-- Receipt columns added on main (2026-12-05 receipt references / FTI link, non-VAT confirmation):
-- ReceiptItems columns AG:AK. Mapped in scripts/migration/schema-map.mjs.
alter table aic.receipt_items
  add column fti_control_no text,
  add column no_receipt_number boolean,
  add column non_vat_reason text,
  add column non_vat_confirmed_by text,
  add column non_vat_confirmed_at timestamptz;
