-- Photos on inspection checklist items (docs/INSPECTION_ITEM_PHOTOS.md).
--
-- * A photo taken for a checklist item is evidence on the inspection, as before, and now names its item.
-- * An employee who runs an inspection from a QR code with their employee number has no account, so their photo keeps
--   their name instead of an uploader.
-- * The Field app used to put the item's id in the photo's description ("Checklist photo [<id>]: <question>"). Those
--   photos get the column, and a description fit to read.

alter table public.forge_record_evidence
  add column if not exists inspection_item_id uuid references public.forge_inspection_items(id) on delete set null,
  add column if not exists uploaded_by_name text;

create index if not exists forge_record_evidence_inspection_item_idx
  on public.forge_record_evidence (inspection_item_id)
  where inspection_item_id is not null;

alter table public.forge_record_evidence drop constraint if exists forge_record_evidence_uploaded_by_check;
alter table public.forge_record_evidence
  add constraint forge_record_evidence_uploaded_by_check
  check (
    uploaded_by is not null
    or storage_bucket = 'forge-1x-documents'
    or source_system is not distinct from 'forge_1x'
    or (resource_type = 'inspection' and uploaded_by_name is not null)
  );

update public.forge_record_evidence e
set inspection_item_id = i.id,
    description = left('Checklist photo: ' || i.prompt, 500)
from public.forge_inspection_items i
where e.resource_type = 'inspection'
  and e.inspection_item_id is null
  and e.description like 'Checklist photo [%'
  and i.inspection_id = e.resource_id
  and i.organization_id = e.organization_id
  and i.id::text = lower(substring(e.description from 18 for 36));
