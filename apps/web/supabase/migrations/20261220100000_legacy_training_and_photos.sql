-- Consolidation phase 4: training records and inline photos from 1.0 (Forge Platform), copied by
-- scripts/legacy-migration/migrate-tenant.cjs (docs/DATA_MIGRATION_1X.md).
--
-- * Training: 1.0's certificate uploads on training records stay where 1.0 stored them, like incident files. A
--   training attachment now says which bucket it is in: 'forge-training' (2.0's own, as before) or
--   'forge-1x-documents' (1.0's document storage, storage_path being 1.0's object key). 2.0 only reads those.
-- * Training joins the modules forge_legacy_module_cutover can switch.
-- * Inline photos: 1.0 kept some photos inside corrective-action payloads and form answers (data URLs). The copy
--   uploads them to forge-evidence and records them as evidence on the copied record. 1.0 didn't record who took them,
--   so an evidence row copied from 1.0 (source_system 'forge_1x') may have no uploader, like 1.0's files.

alter table public.forge_training_completion_files
  add column if not exists storage_bucket text not null default 'forge-training';

alter table public.forge_training_completion_files drop constraint if exists forge_training_completion_files_storage_bucket_check;
alter table public.forge_training_completion_files
  add constraint forge_training_completion_files_storage_bucket_check check (storage_bucket in ('forge-training', 'forge-1x-documents'));

alter table public.forge_record_evidence
  add column if not exists source_system text;

alter table public.forge_record_evidence drop constraint if exists forge_record_evidence_source_system_check;
alter table public.forge_record_evidence
  add constraint forge_record_evidence_source_system_check check (source_system is null or source_system = 'forge_1x');

alter table public.forge_record_evidence drop constraint if exists forge_record_evidence_uploaded_by_check;
alter table public.forge_record_evidence
  add constraint forge_record_evidence_uploaded_by_check
  check (uploaded_by is not null or storage_bucket = 'forge-1x-documents' or source_system is not distinct from 'forge_1x');

alter table public.forge_legacy_module_cutover drop constraint if exists forge_legacy_module_cutover_module_check;
alter table public.forge_legacy_module_cutover
  add constraint forge_legacy_module_cutover_module_check
  check (module in ('structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies', 'training'));
