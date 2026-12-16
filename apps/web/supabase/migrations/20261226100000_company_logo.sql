-- A company logo for printed records (first: the Medical Evaluation / Treatment Refusal Acknowledgment and its
-- emailed PDF). Company administrators upload it on Company Settings (tenant.settings.manage); it is a PNG or JPEG
-- kept privately in the 'forge-branding' bucket at <org>/<file>, and logo_path holds that path.
--
-- organizations.logo_url (Forge Creator) is a link, not a stored file, and nothing reads it; it is left as it is.

alter table public.organizations
  add column if not exists logo_path text;

comment on column public.organizations.logo_path is
  'Path of the company logo in the forge-branding storage bucket (<organization id>/<file>), or null for none.';

insert into storage.buckets (id, name, public, file_size_limit)
values ('forge-branding', 'forge-branding', false, 1048576)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;
