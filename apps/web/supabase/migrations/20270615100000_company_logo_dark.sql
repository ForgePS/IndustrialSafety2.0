-- An optional second company logo for dark mode, for a logo whose dark lettering can't be read on a dark background.
-- Uploaded on Company Settings beside the main logo and kept the same way ('forge-branding' at <org>/<file>).

alter table public.organizations
  add column if not exists logo_dark_path text;

comment on column public.organizations.logo_dark_path is
  'Path of the company logo for dark mode in the forge-branding storage bucket (<organization id>/<file>), or null to show logo_path on white.';
