-- Sales Invoices feed the accounting tracker's Sales Invoice tab through the mirror, like Service Invoices do.
drop trigger if exists mirror_sales_invoices on aic.sales_invoices;
create trigger mirror_sales_invoices after insert or update or delete on aic.sales_invoices
  for each row execute function aic.mirror_mark('SalesInvoices', 'invoice_no', 'Tracker:SalesInvoices', 'invoice_no');
drop trigger if exists mirror_sales_invoice_items on aic.sales_invoice_items;
create trigger mirror_sales_invoice_items after insert or update or delete on aic.sales_invoice_items
  for each row execute function aic.mirror_mark('SalesInvoiceItems', 'id', 'Tracker:SalesInvoices', 'invoice_no');

-- First run: queue every invoice already in scope (2313 and later), so the missing ones reach the tab.
insert into aic.mirror_dirty (tab, key, changed_at)
select 'Tracker:SalesInvoices', invoice_no, clock_timestamp() from aic.sales_invoices
where invoice_no ~ '^[0-9]+$' and invoice_no::bigint >= 2313 and coalesce(status, '') <> 'draft'
on conflict (tab, key) do nothing;
