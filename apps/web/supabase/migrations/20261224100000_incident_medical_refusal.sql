-- Port of 1.0's Incidents -> Medical Refusals (industrial-web medical-refusal-acknowledgment): the
-- Medical Evaluation / Treatment Refusal Acknowledgment, now with a Patient Statement the employee writes in
-- their own words. 2.0 records a refusal as an incident of type "medical_refusal"; the acknowledgment's answers
-- and signatures are one JSON object on the incident (src/lib/forgeMedicalRefusalRules.ts reads and checks it).

alter table public.forge_incidents
  add column if not exists medical_refusal jsonb;

alter table public.forge_incidents drop constraint if exists forge_incidents_medical_refusal_object;
alter table public.forge_incidents
  add constraint forge_incidents_medical_refusal_object
  check (medical_refusal is null or jsonb_typeof(medical_refusal) = 'object');

comment on column public.forge_incidents.medical_refusal is
  'Medical Evaluation / Treatment Refusal Acknowledgment (incident_type medical_refusal): confirmations, services offered, decision, patient statement, signatures.';

insert into public.forge_lookup_options
  (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, 'medical_refusal', 'Medical Refusal',
  'An employee declined offered medical evaluation, treatment or transportation.', 65, true, true
from public.forge_lookup_definitions d
where d.lookup_key = 'incidents.type'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;
