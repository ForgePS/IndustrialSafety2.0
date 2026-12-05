-- Consolidation phase 4: files from 1.0 (Forge Platform).
--
-- 2.0 keeps 1.0's file storage, so 1.0 files are not copied. Each one is recorded as shared evidence on the 2.0 record
-- it belongs to (forge_record_evidence), pointing at the object 1.0 already stores, by
-- scripts/legacy-migration/migrate-tenant.cjs. So far: incident attachments.
--
-- * storage_bucket says where the object is. 'forge-evidence' is 2.0's own evidence (as before). 'forge-1x-documents'
--   is 1.0's document storage, with storage_path its object key as 1.0 has it (tenants/<tenant>/incidents/...).
--   2.0 only reads those objects: archiving the evidence row leaves the object, which 1.0 may still use.
-- * 1.0 accepted incident files up to 25 MB. Uploads made in 2.0 are still held to 10 MB by the upload route.
-- * The person who uploaded a file in 1.0 may have no 2.0 account (left, or never signed in). Their files are kept,
--   with no uploader. Files uploaded in 2.0 always record one.

alter table public.forge_record_evidence
  add column if not exists storage_bucket text not null default 'forge-evidence';

alter table public.forge_record_evidence drop constraint if exists forge_record_evidence_storage_bucket_check;
alter table public.forge_record_evidence
  add constraint forge_record_evidence_storage_bucket_check check (storage_bucket in ('forge-evidence', 'forge-1x-documents'));

alter table public.forge_record_evidence drop constraint if exists forge_record_evidence_size_bytes_check;
alter table public.forge_record_evidence
  add constraint forge_record_evidence_size_bytes_check check (size_bytes between 1 and 26214400);

-- Only 1.0's files may lack an uploader.
alter table public.forge_record_evidence alter column uploaded_by drop not null;
alter table public.forge_record_evidence drop constraint if exists forge_record_evidence_uploaded_by_check;
alter table public.forge_record_evidence
  add constraint forge_record_evidence_uploaded_by_check check (uploaded_by is not null or storage_bucket = 'forge-1x-documents');
