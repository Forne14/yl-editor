-- Revisions record the registry version their payload was written under, so restoreRevision can migrate an old one.
-- NULL means unknown: a revision written before this migration whose version cannot be proven.
ALTER TABLE revisions ADD COLUMN payload_version INTEGER;
