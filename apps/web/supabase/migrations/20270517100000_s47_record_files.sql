-- Port slice 47: files on records copied from 1.0.
--
-- A file on one of 1.0's titled records or lockouts is evidence with resource_type 'legacy_record'
-- (lib/forgeLegacyFiles.ts decides who sees it). A file on a 1.0 workers' comp case is evidence on the 2.0 case. 1.0 kept
-- those without showing them to anyone or saying which are medical, so each asks for the medical permission as well as
-- the case: view_permission is a permission a person needs besides seeing the record.

alter table public.forge_record_evidence add column if not exists view_permission text;

alter table public.forge_record_evidence drop constraint if exists forge_record_evidence_view_permission_check;
alter table public.forge_record_evidence
  add constraint forge_record_evidence_view_permission_check check (view_permission is null or view_permission = 'workers_comp.medical.view');
