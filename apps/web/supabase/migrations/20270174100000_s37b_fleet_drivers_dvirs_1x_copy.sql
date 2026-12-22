-- Port slice 37b: 1.0's company drivers (the insurance MVR roster) and DVIRs, copied by the fleet module of
-- scripts/legacy-migration/migrate-tenant.cjs. MVR reports, MVR consents and license copies 1.0 stored stay where 1.0
-- stored them (forge-1x-documents) and are read there, as copied training certificates and evidence are; files 2.0
-- uploads, and ones 1.0 kept inside the record, are in forge-dot.

alter table public.forge_dot_files
  add column if not exists storage_bucket text not null default 'forge-dot';

alter table public.forge_dot_files drop constraint if exists forge_dot_files_storage_bucket_check;
alter table public.forge_dot_files
  add constraint forge_dot_files_storage_bucket_check check (storage_bucket in ('forge-dot', 'forge-1x-documents'));
