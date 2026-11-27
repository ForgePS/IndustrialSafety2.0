-- Port slice 22 follow-up (UI): a Corrective Action opened from an exposure monitoring sample is recorded with
-- source_type 'chemical_exposure' (source_id = forge_chemical_exposures.id; forge_chemical_link_capa stores the link on
-- the sample). List it as a Corrective Action source so the CAPA pages label it like the other module sources.

insert into public.forge_lookup_options (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, 'chemical_exposure', 'Chemical exposure sample', 'Originated from an exposure monitoring sample (Chemical Safety).', 130, true, true
from public.forge_lookup_definitions d
where d.lookup_key = 'corrective_actions.source_type'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;
