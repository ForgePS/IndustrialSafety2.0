-- Port of 1.0's Incidents -> Drug & alcohol consent and test (industrial-web drug-alcohol-incident): one consent
-- form per employee on any incident, for post-accident or other required drug and/or alcohol testing. Each form's
-- acknowledgments, signatures and test details are one object in this array (src/lib/forgeDrugAlcoholConsentRules.ts
-- reads and checks them).

alter table public.forge_incidents
  add column if not exists drug_alcohol_consents jsonb not null default '[]'::jsonb;

alter table public.forge_incidents drop constraint if exists forge_incidents_drug_alcohol_consents_array;
alter table public.forge_incidents
  add constraint forge_incidents_drug_alcohol_consents_array
  check (jsonb_typeof(drug_alcohol_consents) = 'array');

comment on column public.forge_incidents.drug_alcohol_consents is
  'Drug & Alcohol Consent and Test forms, one per employee: reason, consent acknowledgments, employee and witness signatures, test status, collection and results.';
