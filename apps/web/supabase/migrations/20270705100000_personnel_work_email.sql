-- A person's work email, kept apart from their own (forge_personnel.email). Reports and forms emailed to people go to
-- the work email when there is one, as in Forge 1.0, which had both.

alter table public.forge_personnel
  add column if not exists work_email text;

insert into public.forge_form_fields
(form_id, field_key, label, help_text, placeholder, field_type, lookup_id, section_key, section_label, sort_order, width, is_required, can_hide, can_reorder, can_change_required, can_change_input_type, can_change_lookup)
select
  fd.id, 'work_email', 'Work Email', 'Email address the company gave this person. Reports are sent here first.', 'name@company.com', 'email', null,
  'contact', 'Contact', 52, 'half', false, true, true, true, false, false
from public.forge_form_definitions fd
where fd.form_key = 'personnel.profile'
on conflict (form_id, field_key) do nothing;

update public.forge_form_fields field
set help_text = 'Personal or main email address. Used when there is no work email.', placeholder = 'name@example.com'
from public.forge_form_definitions fd
where fd.id = field.form_id
  and fd.form_key = 'personnel.profile'
  and field.field_key = 'email'
  and field.help_text = 'Primary work email address.';

-- Saved import mappings: a "work email" column that was read as Email, or had no field, is now offered as Work Email.
update public.forge_import_profiles p
set mapping = coalesce(
      (select jsonb_object_agg(e.key, e.value)
       from jsonb_each(p.mapping) e
       where not (e.value in ('null'::jsonb, '"email"'::jsonb)
         and regexp_replace(lower(e.key), '[^a-z0-9]', '', 'g') = any (array['workemail','companyemail','businessemail']))),
      '{}'::jsonb),
    updated_at = now()
where p.import_type = 'personnel'
  and exists (
    select 1 from jsonb_each(p.mapping) e
    where e.value in ('null'::jsonb, '"email"'::jsonb)
      and regexp_replace(lower(e.key), '[^a-z0-9]', '', 'g') = any (array['workemail','companyemail','businessemail']));
