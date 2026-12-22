-- Every column of an HR employee export has a place on the person.
-- Middle name, suffix, division, date of birth, sex, home address and emergency contacts were already stored; this
-- adds the company phone (often an extension or a word, so free text) and a second email, puts both on the Personnel
-- Profile form, and lets saved Import Center mappings pick up the new personnel fields.

alter table public.forge_personnel
  add column if not exists work_phone text,
  add column if not exists secondary_email text;

insert into public.forge_form_fields
(form_id, field_key, label, help_text, placeholder, field_type, lookup_id, section_key, section_label, sort_order, width, is_required, can_hide, can_reorder, can_change_required, can_change_input_type, can_change_lookup)
select
  fd.id, v.field_key, v.label, v.help_text, v.placeholder, v.field_type, null,
  'contact', 'Contact', v.sort_order, 'half', false, true, true, true, false, false
from (
  values
    ('secondary_email','Second Email','Another email address for this person.','name@example.com','email',55),
    ('work_phone','Company Phone','Company phone number or extension.','Enter number or extension','text',65)
) as v(field_key, label, help_text, placeholder, field_type, sort_order)
join public.forge_form_definitions fd on fd.form_key='personnel.profile'
on conflict (form_id, field_key) do nothing;

-- A saved mapping keeps "Not imported" for every column that had no field when it was saved, and a saved choice wins
-- over recognising the heading. Drop only those entries, and only for headings the new fields recognise, so the next
-- file maps them (the mapping is still shown for review before anything is imported).
update public.forge_import_profiles p
set mapping = coalesce(
      (select jsonb_object_agg(e.key, e.value)
       from jsonb_each(p.mapping) e
       where not (e.value = 'null'::jsonb and regexp_replace(lower(e.key), '[^a-z0-9]', '', 'g') = any (array[
         'middlename','middleinit','middleinitial','suffix','companyphone','workphone','email2',
         'address','homeaddress','streetaddress','city','state','zip','zipcode','postalcode',
         'dateofbirth','dob','birthdate','sex','gender',
         'emergencycontactname','emergencycontactrelationship','emergencycontactphone','emergencycontactcellphone',
         'emergencycontactname2','emergencycontactrelationship2','emergencycontactphone2']))),
      '{}'::jsonb),
    updated_at = now()
where p.import_type = 'personnel'
  and exists (select 1 from jsonb_each(p.mapping) e where e.value = 'null'::jsonb);
