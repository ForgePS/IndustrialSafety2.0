-- Personnel copied from Forge 1.0: clear the company's shared address (1.0's "company email", e.g. info@<company>) that
-- the copy gave to people with no email of their own. It isn't theirs, and anything emailed to them went to that inbox.
-- An address is shared when 1.0 had it as the company email of two or more people. A person's own address is kept, and
-- 1.0's value stays in forge_legacy_links.snapshot.
with shared as (
  select organization_id, lower(btrim(snapshot->>'company_email')) as email
  from public.forge_legacy_links
  where source_table = 'industrial_personnel'
    and target_table = 'forge_personnel'
    and btrim(coalesce(snapshot->>'company_email', '')) <> ''
  group by 1, 2
  having count(distinct source_id) > 1
), cleared as (
  update public.forge_personnel person
  set email = null, updated_at = now()
  from shared
  where person.organization_id = shared.organization_id
    and lower(btrim(person.email)) = shared.email
  returning person.id
)
-- Personnel imports must not put it back.
update public.forge_import_settings settings
set default_personnel_email = null
from shared
where settings.organization_id = shared.organization_id
  and lower(btrim(settings.default_personnel_email)) = shared.email;
