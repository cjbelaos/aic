-- The Document Tracker offers an unassigned document again and keeps the old entry as history
-- (invoices plan Task 1). One live custody record per document; unassigned entries are exempt.
drop index if exists aic.document_handovers_document_key;
create unique index document_handovers_document_key on aic.document_handovers (document_type, document_number)
  where status is distinct from 'unassigned';
