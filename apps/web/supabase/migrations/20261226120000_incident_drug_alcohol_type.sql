-- Port of 1.0's Incidents -> Drug/Alcohol (industrial-web reasonable-suspicion.ts): reasonable-suspicion drug and/or
-- alcohol testing. 2.0 records it as an incident of type "drug_alcohol"; the supervisor's observation (signs observed,
-- narrative, DOT coverage, observer and second observer with signatures, removal from duty, transportation, employee
-- statement, follow-up) is one JSON object on the incident (src/lib/forgeReasonableSuspicionRules.ts reads and checks
-- it). The employee's consent and test results are the incident's drug & alcohol consent forms.

alter table public.forge_incidents
  add column if not exists reasonable_suspicion jsonb;

alter table public.forge_incidents drop constraint if exists forge_incidents_reasonable_suspicion_object;
alter table public.forge_incidents
  add constraint forge_incidents_reasonable_suspicion_object
  check (reasonable_suspicion is null or jsonb_typeof(reasonable_suspicion) = 'object');

comment on column public.forge_incidents.reasonable_suspicion is
  'Reasonable suspicion observation (incident_type drug_alcohol): signs observed, narrative, observers and signatures, removal from duty, transportation.';

insert into public.forge_lookup_options
  (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, 'drug_alcohol', 'Drug & Alcohol',
  'Reasonable-suspicion drug and/or alcohol testing: supervisor observations, removal from duty, employee consent and test results.', 66, true, true
from public.forge_lookup_definitions d
where d.lookup_key = 'incidents.type'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;
