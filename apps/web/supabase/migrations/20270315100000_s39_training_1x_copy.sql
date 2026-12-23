-- Port slice 39a: 1.0's training materials in 2.0.
--
-- A material copied from 1.0 is read where 1.0 stored it (storage_bucket 'forge-1x-documents'), as DOT files and
-- training certificates already are. 1.0 accepted more than 2.0's own upload does: Office files, GIF, WebM, Ogg and
-- QuickTime, up to 500 MB. Those hold for 1.0's files only; an upload to 2.0 keeps its types and its 50 MB.

alter table public.forge_training_materials add column if not exists storage_bucket text not null default 'forge-training';

alter table public.forge_training_materials drop constraint if exists forge_training_materials_storage_bucket_check;
alter table public.forge_training_materials add constraint forge_training_materials_storage_bucket_check
  check (storage_bucket in ('forge-training', 'forge-1x-documents'));

alter table public.forge_training_materials drop constraint if exists forge_training_materials_content_type_check;
alter table public.forge_training_materials add constraint forge_training_materials_content_type_check check (
  content_type in ('application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'text/plain')
  or (storage_bucket = 'forge-1x-documents' and content_type in (
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'image/gif', 'video/webm', 'video/quicktime', 'video/ogg'
  ))
);

alter table public.forge_training_materials drop constraint if exists forge_training_materials_size_bytes_check;
alter table public.forge_training_materials add constraint forge_training_materials_size_bytes_check
  check (size_bytes >= 1 and size_bytes <= case when storage_bucket = 'forge-1x-documents' then 500000000 else 52428800 end);
