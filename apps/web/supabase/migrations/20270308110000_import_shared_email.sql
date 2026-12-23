-- Import Center: the address a personnel import gives to people who have no email of their own (null: leave it blank).
-- It is shared by many people, so the app never matches anyone on it.
alter table public.forge_import_settings
  add column if not exists default_personnel_email text
  check (default_personnel_email is null or (length(default_personnel_email) <= 254 and position('@' in default_personnel_email) > 1));
