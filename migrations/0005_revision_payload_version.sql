-- Revisions record the registry version their payload was written under, so restoreRevision can migrate an old one.
-- NULL means unknown. Existing revisions get 1 only where their document is still at payload version 1: any write at
-- version 2 or later moves the document to 2, so every revision of a version 1 document was written at 1. Every other
-- existing revision stays NULL, and restoreRevision validates it as stored rather than guess which migration applies.
ALTER TABLE revisions ADD COLUMN payload_version INTEGER;
UPDATE revisions SET payload_version = 1
  WHERE document_id IN (SELECT id FROM documents WHERE payload_version = 1);
