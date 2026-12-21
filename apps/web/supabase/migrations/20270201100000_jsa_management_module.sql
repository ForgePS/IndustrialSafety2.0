-- =============================================================================
-- JSA Management Module (extends NX-02 JSA/JHA runtime; does not replace it)
--
-- Mapping of the module's logical entities onto the existing JSA model:
--   JSAS              -> forge_jsas lineage root (parent_jsa_id is null)
--   JSA_REVISIONS     -> forge_jsas version rows (+ forge_jsa_revisions lineage links)
--   JSA_STEPS/HAZARDS/CONTROLS/PPE -> forge_jsa_steps / _hazards / _controls / _ppe_items (extended)
--   JSA_PRE_JOB_BRIEFINGS/PARTICIPANTS -> forge_jsa_executions / _execution_participants (extended)
--   JSA_CORRECTIVE_ACTIONS -> forge_corrective_actions via forge_jsa_corrective_action_links
--   JSA_ATTACHMENTS   -> forge_record_evidence (resource_type 'jsa')
--   organization_id is the tenant_id throughout.
--
-- Session setting forge.jsa_lifecycle_bypass = 'on' lets seed scripts load historical demo
-- states without running the lifecycle gates. Application code never sets it.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions (spec key -> repo key: jsa.<x> -> jsa_jha.<x>)
-- -----------------------------------------------------------------------------
insert into public.forge_permission_registry
(permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('jsa_jha.validate','jsa_jha','Validate JSAs','Record site-specific validation and validated residual risk.','JSA / JHA','validate',true,true,'location',false,false,true,'normal',110),
  ('jsa_jha.review','jsa_jha','Review JSAs (Supervisor)','Perform supervisor review of JSA revisions.','JSA / JHA','review',true,true,'location',false,false,true,'normal',120),
  ('jsa_jha.publish','jsa_jha','Publish JSAs','Publish approved revisions for field use, suspend and reinstate.','JSA / JHA','publish',true,true,'organization',true,true,true,'sensitive',130),
  ('jsa_jha.export','jsa_jha','Export JSAs','Export JSA documents, manuals and the master register.','JSA / JHA','export',true,true,'location',false,false,true,'normal',140),
  ('jsa_jha.briefing_manage','jsa_jha','Manage Pre-Job Briefings','Schedule, verify and authorize pre-job safety briefings.','JSA / JHA','manage',true,true,'location',false,false,true,'normal',150),
  ('jsa_jha.stopwork_report','jsa_jha','Report Stop-Work','Submit stop-work reports and additional field hazards.','JSA / JHA','report',true,true,'own',false,false,true,'normal',160),
  ('jsa_jha.stopwork_resolve','jsa_jha','Resolve Stop-Work','Resolve stop-work reports and authorize restart.','JSA / JHA','resolve',true,true,'location',true,true,true,'sensitive',170),
  ('jsa_jha.analytics_view','jsa_jha','View JSA Analytics','View the JSA dashboard and reports.','JSA / JHA','view',true,true,'location',false,false,false,'normal',180),
  ('jsa_jha.templates_import','jsa_jha','Import JSA Templates','Copy industry templates into the organization JSA library.','JSA / JHA','import',true,true,'organization',false,false,true,'normal',190),
  ('jsa_jha.templates_manage','jsa_jha','Manage JSA Templates','Create and import organization JSA template packages.','JSA / JHA','manage',true,true,'organization',true,true,true,'sensitive',200),
  ('jsa_jha.settings_manage','jsa_jha','Manage JSA Settings','Configure JSA approval policy, review frequency and acknowledgment text.','JSA / JHA','manage',true,true,'organization',true,true,true,'sensitive',210)
on conflict (permission_key) do update
set feature_key=excluded.feature_key, name=excluded.name, description=excluded.description,
    permission_group=excluded.permission_group, action=excluded.action, tenant_assignable=true,
    tenant_can_scope=true, default_scope=excluded.default_scope, is_sensitive=excluded.is_sensitive,
    requires_confirmation=excluded.requires_confirmation, audit_use=excluded.audit_use,
    danger_level=excluded.danger_level, sort_order=excluded.sort_order, updated_at=now();

-- Employees: report stop-work / additional hazards on their own work.
insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'own'
from public.forge_role_templates rt
join public.forge_permission_registry p on p.permission_key in ('jsa_jha.stopwork_report')
where rt.template_key='standard-user'
on conflict (template_id, permission_id) do update set allowed=true, scope='own';

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'own'
from public.forge_tenant_roles r
join public.forge_permission_registry p on p.permission_key in ('jsa_jha.stopwork_report')
where r.role_key='employee'
on conflict (role_id, permission_id) do update set allowed=true, scope='own';

-- Supervisors / location administrators: field validation, supervisor review, briefings, stop-work.
insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'location'
from public.forge_role_templates rt
join public.forge_permission_registry p on p.permission_key in (
  'jsa_jha.validate','jsa_jha.review','jsa_jha.export','jsa_jha.briefing_manage',
  'jsa_jha.stopwork_report','jsa_jha.stopwork_resolve','jsa_jha.analytics_view'
)
where rt.template_key='supervisor'
on conflict (template_id, permission_id) do update set allowed=true, scope='location';

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'location'
from public.forge_tenant_roles r
join public.forge_permission_registry p on p.permission_key in (
  'jsa_jha.validate','jsa_jha.review','jsa_jha.export','jsa_jha.briefing_manage',
  'jsa_jha.stopwork_report','jsa_jha.stopwork_resolve','jsa_jha.analytics_view'
)
where r.role_key in ('supervisor','location-administrator')
on conflict (role_id, permission_id) do update set allowed=true, scope='location';

-- Safety managers / company administrators: every JSA permission, organization-wide.
insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'organization'
from public.forge_role_templates rt
join public.forge_permission_registry p on p.permission_key like 'jsa_jha.%'
where rt.template_key in ('safety-manager','company-admin')
on conflict (template_id, permission_id) do update set allowed=true, scope='organization';

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'organization'
from public.forge_tenant_roles r
join public.forge_permission_registry p on p.permission_key like 'jsa_jha.%'
where r.role_key in ('company-administrator','company-owner')
on conflict (role_id, permission_id) do update set allowed=true, scope='organization';

-- Read-only (auditor): view, export and analytics.
insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'organization'
from public.forge_role_templates rt
join public.forge_permission_registry p on p.permission_key in ('jsa_jha.view','jsa_jha.export','jsa_jha.analytics_view')
where rt.template_key='read-only'
on conflict (template_id, permission_id) do update set allowed=true, scope='organization';

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'organization'
from public.forge_tenant_roles r
join public.forge_permission_registry p on p.permission_key in ('jsa_jha.view','jsa_jha.export','jsa_jha.analytics_view')
where r.role_key='read-only'
on conflict (role_id, permission_id) do update set allowed=true, scope='organization';

-- -----------------------------------------------------------------------------
-- 2. Industry / category catalogs (global, platform-managed; new industries need no code)
-- -----------------------------------------------------------------------------
create table if not exists public.forge_jsa_industries (
  industry_key text primary key check (industry_key ~ '^[a-z0-9][a-z0-9_-]{1,79}$'),
  name text not null,
  description text,
  sort_order integer not null default 100,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.forge_jsa_template_categories (
  id uuid primary key default gen_random_uuid(),
  industry_key text not null references public.forge_jsa_industries(industry_key) on delete cascade,
  category_key text not null check (category_key ~ '^[a-z0-9][a-z0-9_-]{1,79}$'),
  name text not null,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  unique (industry_key, category_key)
);

insert into public.forge_jsa_industries (industry_key, name, description, sort_order)
values ('rice-processing','Rice Storage and Processing','Rice receiving, storage, milling, packaging, maintenance and sanitation.',10)
on conflict (industry_key) do update set name=excluded.name, description=excluded.description, updated_at=now();

insert into public.forge_jsa_template_categories (industry_key, category_key, name, sort_order)
values
  ('rice-processing','grain-receiving','Grain Receiving and Unloading',10),
  ('rice-processing','rice-storage','Rice Storage and Grain Handling',20),
  ('rice-processing','milling-processing','Rice Milling and Processing',30),
  ('rice-processing','packaging-distribution','Packaging and Distribution',40),
  ('rice-processing','maintenance-repair','Maintenance and Repair',50),
  ('rice-processing','sanitation-general','Sanitation and General Safety',60)
on conflict (industry_key, category_key) do update set name=excluded.name, sort_order=excluded.sort_order;

-- -----------------------------------------------------------------------------
-- 3. Templates (organization_id null = global, read-only to tenants)
-- -----------------------------------------------------------------------------
create table if not exists public.forge_jsa_template_packages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  package_key text not null check (package_key ~ '^[a-z0-9][a-z0-9_.-]{1,119}$'),
  industry_key text not null references public.forge_jsa_industries(industry_key),
  name text not null,
  package_version text not null default '1',
  expected_template_count integer check (expected_template_count is null or expected_template_count > 0),
  expected_step_count integer check (expected_step_count is null or expected_step_count > 0),
  source_documents jsonb not null default '[]'::jsonb,
  import_status text not null default 'awaiting_source'
    check (import_status in ('awaiting_source','imported','partial','failed')),
  imported_at timestamptz,
  last_import_report jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_jsa_template_packages_key_idx
  on public.forge_jsa_template_packages (coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid), package_key);

create table if not exists public.forge_jsa_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  package_id uuid references public.forge_jsa_template_packages(id) on delete set null,
  industry_key text not null references public.forge_jsa_industries(industry_key),
  category_key text not null,
  template_code text not null check (template_code ~ '^[A-Z0-9][A-Z0-9_-]{1,39}$'),
  title text not null check (char_length(trim(title)) between 3 and 300),
  description text,
  scope text,
  job_classification text,
  status text not null default 'draft' check (status in ('draft','published','retired')),
  validation_status text not null default 'not_validated' check (validation_status = 'not_validated'),
  revision_number text not null default '00' check (revision_number ~ '^[0-9]{2,3}$'),
  authorized_for_field_use boolean not null default false check (authorized_for_field_use = false),
  source_reference text,
  content jsonb not null,
  content_hash text not null,
  step_count integer not null check (step_count > 0),
  hazard_count integer not null check (hazard_count > 0),
  control_count integer not null check (control_count > 0),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  retired_at timestamptz,
  constraint forge_jsa_templates_content_object check (jsonb_typeof(content) = 'object'),
  constraint forge_jsa_templates_steps_array check (jsonb_typeof(content->'steps') = 'array')
);

create unique index if not exists forge_jsa_templates_code_rev_idx
  on public.forge_jsa_templates (coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid), template_code, revision_number);

create index if not exists forge_jsa_templates_browse_idx
  on public.forge_jsa_templates (industry_key, category_key, template_code);

create index if not exists forge_jsa_templates_org_idx
  on public.forge_jsa_templates (organization_id, status);

create table if not exists public.forge_jsa_template_import_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  package_key text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  mode text not null default 'apply' check (mode in ('validate','apply')),
  created_count integer not null default 0,
  updated_count integer not null default 0,
  unchanged_count integer not null default 0,
  error_count integer not null default 0,
  report jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists forge_jsa_template_import_runs_idx
  on public.forge_jsa_template_import_runs (organization_id, created_at desc);

-- -----------------------------------------------------------------------------
-- 4. PPE library and regulatory reference library (global + tenant rows)
-- -----------------------------------------------------------------------------
create table if not exists public.forge_jsa_ppe_types (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  ppe_key text not null check (ppe_key ~ '^[a-z0-9][a-z0-9_]{1,79}$'),
  label text not null,
  category text not null default 'general',
  description text,
  sort_order integer not null default 100,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_jsa_ppe_types_key_idx
  on public.forge_jsa_ppe_types (coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid), ppe_key);

insert into public.forge_jsa_ppe_types (organization_id, ppe_key, label, category, sort_order)
select null, v.k, v.l, v.c, v.s
from (values
  ('safety_glasses','Safety glasses with side shields','eye_face',10),
  ('chemical_goggles','Chemical splash goggles','eye_face',20),
  ('face_shield','Face shield','eye_face',30),
  ('welding_helmet','Welding helmet / filter lens','eye_face',40),
  ('hard_hat','Hard hat','head',50),
  ('bump_cap','Bump cap','head',60),
  ('hearing_protection','Hearing protection (plugs or muffs)','hearing',70),
  ('dust_respirator','Filtering facepiece / particulate respirator','respiratory',80),
  ('air_purifying_respirator','Air-purifying respirator (cartridge)','respiratory',90),
  ('supplied_air_respirator','Supplied-air / SCBA respirator','respiratory',100),
  ('cut_resistant_gloves','Cut-resistant gloves','hand',110),
  ('chemical_gloves','Chemical-resistant gloves','hand',120),
  ('leather_gloves','Leather work gloves','hand',130),
  ('insulated_gloves','Rated electrical insulating gloves','hand',140),
  ('safety_footwear','Safety-toe footwear','foot',150),
  ('high_visibility_vest','High-visibility garment','body',160),
  ('fr_clothing','Arc-rated / flame-resistant clothing','body',170),
  ('chemical_apron','Chemical-resistant apron or suit','body',180),
  ('full_body_harness','Full-body harness','fall_protection',190),
  ('lifeline_lanyard','Lifeline / self-retracting lanyard','fall_protection',200),
  ('personal_gas_monitor','Personal atmospheric monitor','monitoring',210),
  ('lockout_kit','Personal lockout lock and tag','energy_control',220)
) as v(k, l, c, s)
on conflict do nothing;

create table if not exists public.forge_jsa_regulatory_library (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  regulatory_authority text not null,
  standard_number text not null,
  section_number text,
  title text not null,
  edition text,
  applicability text,
  facility_scope text not null default 'verify'
    check (facility_scope in ('all','grain_elevator','rice_mill','grain_handling','verify','site_specific')),
  description text,
  source_url text,
  verification_status text not null default 'unverified' check (verification_status in ('unverified','verified')),
  verified_date date,
  verified_by uuid references auth.users(id) on delete set null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_jsa_regulatory_library_verified check (
    (verification_status = 'verified') = (verified_date is not null)
  )
);

create unique index if not exists forge_jsa_regulatory_library_key_idx
  on public.forge_jsa_regulatory_library (
    coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid),
    regulatory_authority, standard_number, coalesce(section_number, '')
  );

-- Reference identifiers supplied in the module specification. Editions and verification are left
-- blank on purpose: a person must verify each source before it is marked verified.
insert into public.forge_jsa_regulatory_library
  (organization_id, regulatory_authority, standard_number, title, applicability, facility_scope, source_url)
select null, v.a, v.n, v.t, v.app, v.scope, v.url
from (values
  ('OSHA','29 CFR 1910.272','Grain handling facilities','Scope covers grain handling facilities, which include grain elevators and rice mills; some paragraphs apply only to grain elevators. Verify paragraph-level applicability for each facility.','grain_handling','https://www.ecfr.gov/current/title-29/section-1910.272'),
  ('OSHA','29 CFR 1910.146','Permit-required confined spaces','Applies where permit-required confined spaces are present; verify interaction with 1910.272 bin entry provisions.','verify','https://www.ecfr.gov/current/title-29/section-1910.146'),
  ('OSHA','29 CFR 1910.147','The control of hazardous energy (lockout/tagout)','Servicing and maintenance where unexpected energization or release of stored energy could occur.','all','https://www.ecfr.gov/current/title-29/section-1910.147'),
  ('OSHA','29 CFR 1910.132','Personal protective equipment - general requirements','Hazard assessment and PPE selection.','all','https://www.ecfr.gov/current/title-29/section-1910.132'),
  ('OSHA','29 CFR 1910.134','Respiratory protection','Where respirators are required or used.','verify','https://www.ecfr.gov/current/title-29/section-1910.134'),
  ('OSHA','29 CFR 1910.95','Occupational noise exposure','Where noise exposure may reach action levels; requires exposure monitoring to confirm.','verify','https://www.ecfr.gov/current/title-29/section-1910.95'),
  ('OSHA','29 CFR 1910.1200','Hazard communication','Where hazardous chemicals are used or stored.','all','https://www.ecfr.gov/current/title-29/section-1910.1200'),
  ('OSHA','29 CFR 1910.178','Powered industrial trucks','Forklift and powered industrial truck operation.','verify','https://www.ecfr.gov/current/title-29/section-1910.178'),
  ('OSHA','29 CFR 1910.212','General requirements for all machines','Machine guarding.','all','https://www.ecfr.gov/current/title-29/section-1910.212'),
  ('OSHA','29 CFR 1910.252','Welding, cutting and brazing - general requirements','Hot work.','verify','https://www.ecfr.gov/current/title-29/section-1910.252'),
  ('OSHA','29 CFR 1910.28','Duty to have fall protection and falling object protection','Walking-working surfaces and elevated work.','all','https://www.ecfr.gov/current/title-29/section-1910.28'),
  ('OSHA','29 CFR 1910.38','Emergency action plans','Where an emergency action plan is required by an OSHA standard.','verify','https://www.ecfr.gov/current/title-29/section-1910.38'),
  ('NFPA','NFPA 660','Standard for Combustible Dusts and Particulate Solids','Consensus standard; applicability depends on adoption by the authority having jurisdiction.','verify',null),
  ('NFPA','NFPA 70E','Standard for Electrical Safety in the Workplace','Consensus standard for electrical safety work practices.','verify',null)
) as v(a, n, t, app, scope, url)
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- 5. Tenant settings
-- -----------------------------------------------------------------------------
create table if not exists public.forge_jsa_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  block_high_residual boolean not null default true,
  block_critical_residual boolean not null default true,
  additional_approval_stages jsonb not null default '[]'::jsonb
    check (jsonb_typeof(additional_approval_stages) = 'array'),
  default_review_frequency_days integer not null default 365 check (default_review_frequency_days between 1 and 3650),
  review_due_soon_days integer not null default 30 check (review_due_soon_days between 1 and 365),
  acknowledgment_statement text not null default
    'I have reviewed this Job Safety Analysis, understand the hazards, required controls, PPE, permits, emergency procedures and stop-work criteria, and will follow them. This acknowledgment does not replace required training, certification or permits.',
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 6. forge_jsas: revision-level content, validation and lifecycle columns
-- -----------------------------------------------------------------------------
alter table public.forge_jsas drop constraint if exists forge_jsas_status_check;
alter table public.forge_jsas add constraint forge_jsas_status_check check (status in (
  'draft','site_validation','supervisor_review','safety_manager_review','changes_requested',
  'rejected','in_review','approved','active','suspended','superseded','retired','archived'
));

alter table public.forge_jsas add column if not exists department_id uuid references public.forge_departments(id) on delete set null;
alter table public.forge_jsas add column if not exists work_area_id uuid references public.forge_areas(id) on delete set null;
alter table public.forge_jsas add column if not exists equipment_id uuid references public.forge_assets(id) on delete set null;
alter table public.forge_jsas add column if not exists template_id uuid references public.forge_jsa_templates(id) on delete set null;
alter table public.forge_jsas add column if not exists template_code text;
alter table public.forge_jsas add column if not exists template_revision text;
alter table public.forge_jsas add column if not exists source_type text not null default 'custom';
alter table public.forge_jsas add column if not exists job_classification text;
alter table public.forge_jsas add column if not exists scope text;
alter table public.forge_jsas add column if not exists owner_user_id uuid references auth.users(id) on delete set null;
alter table public.forge_jsas add column if not exists supervisor_personnel_id uuid references public.forge_personnel(id) on delete set null;
alter table public.forge_jsas add column if not exists review_frequency_days integer;
alter table public.forge_jsas add column if not exists authorized_personnel_requirements text;
alter table public.forge_jsas add column if not exists training_requirements_text text;
alter table public.forge_jsas add column if not exists emergency_procedures text;
alter table public.forge_jsas add column if not exists stop_work_criteria text;
alter table public.forge_jsas add column if not exists site_validation_requirements text;
alter table public.forge_jsas add column if not exists site_validation_checklist jsonb not null default '{}'::jsonb;
alter table public.forge_jsas add column if not exists validation_status text not null default 'not_validated';
alter table public.forge_jsas add column if not exists validation_evidence text;
alter table public.forge_jsas add column if not exists validated_by uuid references auth.users(id) on delete set null;
alter table public.forge_jsas add column if not exists validated_at timestamptz;
alter table public.forge_jsas add column if not exists review_cycle integer not null default 0;
alter table public.forge_jsas add column if not exists submitted_at timestamptz;
alter table public.forge_jsas add column if not exists superseded_at timestamptz;
alter table public.forge_jsas add column if not exists suspended_at timestamptz;
alter table public.forge_jsas add column if not exists suspended_reason text;

alter table public.forge_jsas drop constraint if exists forge_jsas_source_type_check;
alter table public.forge_jsas add constraint forge_jsas_source_type_check check (source_type in ('custom','template','revision'));
alter table public.forge_jsas drop constraint if exists forge_jsas_validation_status_check;
alter table public.forge_jsas add constraint forge_jsas_validation_status_check
  check (validation_status in ('not_validated','in_progress','validated','invalidated'));
alter table public.forge_jsas drop constraint if exists forge_jsas_review_frequency_check;
alter table public.forge_jsas add constraint forge_jsas_review_frequency_check
  check (review_frequency_days is null or review_frequency_days between 1 and 3650);
alter table public.forge_jsas drop constraint if exists forge_jsas_checklist_object;
alter table public.forge_jsas add constraint forge_jsas_checklist_object check (jsonb_typeof(site_validation_checklist) = 'object');

-- "Revision 00" is version 1. Generated so it can never disagree with version.
alter table public.forge_jsas add column if not exists revision_label text
  generated always as (lpad((version - 1)::text, 2, '0')) stored;

-- Field use requires an ACTIVE revision that completed site-specific validation.
alter table public.forge_jsas add column if not exists authorized_for_field_use boolean
  generated always as (status = 'active' and validation_status = 'validated' and archived_at is null) stored;

alter table public.forge_jsas drop constraint if exists forge_jsas_org_id_key;
alter table public.forge_jsas add constraint forge_jsas_org_id_key unique (organization_id, id);

create index if not exists forge_jsas_org_department_idx on public.forge_jsas (organization_id, department_id);
create index if not exists forge_jsas_org_work_area_idx on public.forge_jsas (organization_id, work_area_id);
create index if not exists forge_jsas_org_equipment_idx on public.forge_jsas (organization_id, equipment_id);
create index if not exists forge_jsas_org_template_idx on public.forge_jsas (organization_id, template_id);
create index if not exists forge_jsas_org_review_due_idx on public.forge_jsas (organization_id, review_due_at) where archived_at is null;
create index if not exists forge_jsas_org_field_use_idx on public.forge_jsas (organization_id, authorized_for_field_use) where authorized_for_field_use;

-- -----------------------------------------------------------------------------
-- 7. Step / hazard / control / PPE extensions
-- -----------------------------------------------------------------------------
alter table public.forge_jsa_steps drop constraint if exists forge_jsa_steps_org_id_key;
alter table public.forge_jsa_steps add constraint forge_jsa_steps_org_id_key unique (organization_id, id);

alter table public.forge_jsa_hazards add column if not exists potential_consequence text;
alter table public.forge_jsa_hazards add column if not exists validated_likelihood_key text;
alter table public.forge_jsa_hazards add column if not exists validated_severity_key text;
alter table public.forge_jsa_hazards add column if not exists validated_score integer;
alter table public.forge_jsa_hazards add column if not exists validated_band_key text;
alter table public.forge_jsa_hazards add column if not exists validation_status text not null default 'not_validated';
alter table public.forge_jsa_hazards add column if not exists validation_notes text;
alter table public.forge_jsa_hazards add column if not exists validated_by uuid references auth.users(id) on delete set null;
alter table public.forge_jsa_hazards add column if not exists validated_at timestamptz;
alter table public.forge_jsa_hazards add column if not exists assessed_by uuid references auth.users(id) on delete set null;
alter table public.forge_jsa_hazards drop constraint if exists forge_jsa_hazards_validation_status_check;
alter table public.forge_jsa_hazards add constraint forge_jsa_hazards_validation_status_check
  check (validation_status in ('not_validated','validated'));
alter table public.forge_jsa_hazards drop constraint if exists forge_jsa_hazards_org_id_key;
alter table public.forge_jsa_hazards add constraint forge_jsa_hazards_org_id_key unique (organization_id, id);
alter table public.forge_jsa_hazards drop constraint if exists forge_jsa_hazards_scores_positive;
alter table public.forge_jsa_hazards add constraint forge_jsa_hazards_scores_positive check (
  (risk_score is null or risk_score between 1 and 25)
  and (residual_score is null or residual_score between 1 and 25)
  and (validated_score is null or validated_score between 1 and 25)
);

alter table public.forge_jsa_controls add column if not exists responsible_role text;
alter table public.forge_jsa_controls add column if not exists mandatory boolean not null default true;
alter table public.forge_jsa_controls add column if not exists verification_required boolean not null default false;
alter table public.forge_jsa_controls add column if not exists verification_method text;
alter table public.forge_jsa_controls add column if not exists control_status text not null default 'proposed';
alter table public.forge_jsa_controls add column if not exists verified_by uuid references auth.users(id) on delete set null;
alter table public.forge_jsa_controls add column if not exists verified_at timestamptz;
alter table public.forge_jsa_controls add column if not exists verification_notes text;
alter table public.forge_jsa_controls drop constraint if exists forge_jsa_controls_status_check;
alter table public.forge_jsa_controls add constraint forge_jsa_controls_status_check
  check (control_status in ('proposed','verified','not_verified','not_applicable'));

alter table public.forge_jsa_ppe_items add column if not exists ppe_type_key text;
alter table public.forge_jsa_ppe_items add column if not exists conditional_requirement text;
alter table public.forge_jsa_ppe_items add column if not exists inspection_requirements text;

-- -----------------------------------------------------------------------------
-- 8. New revision-scoped content tables
-- -----------------------------------------------------------------------------
create table if not exists public.forge_jsa_permit_requirements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  jsa_id uuid not null,
  permit_type_key text not null check (permit_type_key ~ '^[a-z0-9][a-z0-9_]{1,79}$'),
  required boolean not null default true,
  conditional_requirement text,
  verification_requirements text,
  sort_order integer not null default 100,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, jsa_id) references public.forge_jsas (organization_id, id) on delete cascade,
  constraint forge_jsa_permit_requirements_conditional check (required or conditional_requirement is not null),
  unique (organization_id, jsa_id, permit_type_key)
);

create index if not exists forge_jsa_permit_requirements_jsa_idx
  on public.forge_jsa_permit_requirements (organization_id, jsa_id, sort_order);

create table if not exists public.forge_jsa_regulatory_references (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  jsa_id uuid not null,
  library_id uuid references public.forge_jsa_regulatory_library(id) on delete set null,
  regulatory_authority text not null,
  standard_number text not null,
  section_number text,
  edition text,
  applicability text,
  facility_scope text not null default 'verify'
    check (facility_scope in ('all','grain_elevator','rice_mill','grain_handling','verify','site_specific')),
  description text,
  source_url text,
  verified_date date,
  sort_order integer not null default 100,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, jsa_id) references public.forge_jsas (organization_id, id) on delete cascade
);

create index if not exists forge_jsa_regulatory_references_jsa_idx
  on public.forge_jsa_regulatory_references (organization_id, jsa_id, sort_order);

-- Approval / validation decisions with electronic signatures. Append-only.
create table if not exists public.forge_jsa_approvals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  jsa_id uuid not null,
  review_cycle integer not null,
  approval_stage text not null check (approval_stage ~ '^[a-z0-9][a-z0-9_]{1,59}$'),
  approver_user_id uuid not null references auth.users(id) on delete restrict,
  decision text not null check (decision in ('validated','approved','changes_requested','rejected')),
  comments text,
  from_status text,
  to_status text,
  signature_method text check (signature_method in ('typed_name','drawn','click_confirm')),
  signature_name text,
  signature_data text check (signature_data is null or signature_data like 'data:image/%'),
  signature_reference text,
  signed_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (organization_id, jsa_id) references public.forge_jsas (organization_id, id) on delete cascade,
  constraint forge_jsa_approvals_signature check (
    decision not in ('validated','approved')
    or (signature_method is not null and signature_reference is not null and signed_at is not null
        and char_length(trim(coalesce(signature_name, ''))) >= 2)
  ),
  constraint forge_jsa_approvals_comment check (
    decision not in ('changes_requested','rejected') or char_length(trim(coalesce(comments, ''))) > 0
  )
);

create index if not exists forge_jsa_approvals_jsa_idx
  on public.forge_jsa_approvals (organization_id, jsa_id, review_cycle, created_at);

-- Employee acknowledgment of a specific revision. Append-only.
create table if not exists public.forge_jsa_acknowledgments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  jsa_id uuid not null,
  root_jsa_id uuid not null,
  personnel_id uuid not null references public.forge_personnel(id) on delete restrict,
  user_id uuid references auth.users(id) on delete set null,
  acknowledgment_statement text not null,
  acknowledged_at timestamptz not null default now(),
  signature_method text not null check (signature_method in ('typed_name','drawn','click_confirm')),
  signature_name text not null check (char_length(trim(signature_name)) >= 2),
  signature_data text check (signature_data is null or signature_data like 'data:image/%'),
  signature_reference text not null,
  completion_status text not null default 'completed' check (completion_status in ('completed')),
  created_at timestamptz not null default now(),
  foreign key (organization_id, jsa_id) references public.forge_jsas (organization_id, id) on delete cascade,
  foreign key (organization_id, root_jsa_id) references public.forge_jsas (organization_id, id) on delete cascade,
  unique (organization_id, jsa_id, personnel_id)
);

create index if not exists forge_jsa_acknowledgments_root_idx
  on public.forge_jsa_acknowledgments (organization_id, root_jsa_id, personnel_id);

create table if not exists public.forge_jsa_assignments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  root_jsa_id uuid not null,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default now(),
  due_date date,
  completion_status text not null default 'assigned' check (completion_status in ('assigned','canceled')),
  notes text,
  canceled_at timestamptz,
  canceled_by uuid references auth.users(id) on delete set null,
  foreign key (organization_id, root_jsa_id) references public.forge_jsas (organization_id, id) on delete cascade
);

create unique index if not exists forge_jsa_assignments_open_idx
  on public.forge_jsa_assignments (organization_id, root_jsa_id, personnel_id)
  where completion_status = 'assigned';
create index if not exists forge_jsa_assignments_person_idx
  on public.forge_jsa_assignments (organization_id, personnel_id, completion_status);

-- Risk assessment history (written by trigger on every score change).
create table if not exists public.forge_jsa_risk_history (
  id bigserial primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  jsa_id uuid not null,
  hazard_id uuid not null,
  phase text not null check (phase in ('initial','residual','validated')),
  likelihood_key text,
  severity_key text,
  score integer,
  band_key text,
  actor_user_id uuid references auth.users(id) on delete set null,
  recorded_at timestamptz not null default now(),
  foreign key (organization_id, hazard_id) references public.forge_jsa_hazards (organization_id, id) on delete cascade
);

create index if not exists forge_jsa_risk_history_hazard_idx
  on public.forge_jsa_risk_history (organization_id, hazard_id, recorded_at desc);
create index if not exists forge_jsa_risk_history_jsa_idx
  on public.forge_jsa_risk_history (organization_id, jsa_id, recorded_at desc);

-- -----------------------------------------------------------------------------
-- 9. Pre-job briefings (forge_jsa_executions), stop-work, field hazards, CAPA links
-- -----------------------------------------------------------------------------
alter table public.forge_jsa_executions add column if not exists work_location text;
alter table public.forge_jsa_executions add column if not exists scheduled_at timestamptz;
alter table public.forge_jsa_executions add column if not exists equipment_id uuid references public.forge_assets(id) on delete set null;
alter table public.forge_jsa_executions add column if not exists environmental_conditions text;
alter table public.forge_jsa_executions add column if not exists additional_hazards text;
alter table public.forge_jsa_executions add column if not exists additional_controls text;
alter table public.forge_jsa_executions add column if not exists permit_verification jsonb not null default '[]'::jsonb;
alter table public.forge_jsa_executions add column if not exists verification_checklist jsonb not null default '{}'::jsonb;
alter table public.forge_jsa_executions add column if not exists reassessment_required boolean not null default false;
alter table public.forge_jsa_executions add column if not exists reassessment_reason text;
alter table public.forge_jsa_executions add column if not exists authorization_status text not null default 'pending';
alter table public.forge_jsa_executions add column if not exists authorized_by uuid references auth.users(id) on delete set null;
alter table public.forge_jsa_executions add column if not exists authorized_at timestamptz;
alter table public.forge_jsa_executions drop constraint if exists forge_jsa_executions_authorization_check;
alter table public.forge_jsa_executions add constraint forge_jsa_executions_authorization_check
  check (authorization_status in ('pending','authorized','blocked'));
alter table public.forge_jsa_executions drop constraint if exists forge_jsa_executions_org_id_key;
alter table public.forge_jsa_executions add constraint forge_jsa_executions_org_id_key unique (organization_id, id);
alter table public.forge_jsa_execution_participants add column if not exists signature_name text;
alter table public.forge_jsa_execution_participants add column if not exists signature_reference text;

create table if not exists public.forge_jsa_stop_work_sequences (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  seq_year integer not null,
  next_value integer not null default 1 check (next_value > 0),
  primary key (organization_id, seq_year)
);

create or replace function public.next_forge_jsa_stop_work_number(p_organization_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_year integer := extract(year from now())::integer;
  v_number integer;
begin
  insert into public.forge_jsa_stop_work_sequences (organization_id, seq_year, next_value)
  values (p_organization_id, v_year, 2)
  on conflict (organization_id, seq_year)
  do update set next_value = public.forge_jsa_stop_work_sequences.next_value + 1
  returning next_value - 1 into v_number;
  return 'SWR-' || v_year::text || '-' || lpad(v_number::text, 6, '0');
end;
$$;

revoke all on function public.next_forge_jsa_stop_work_number(uuid) from public;
grant execute on function public.next_forge_jsa_stop_work_number(uuid) to service_role;

create table if not exists public.forge_jsa_stop_work_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  report_number text not null,
  jsa_id uuid,
  execution_id uuid,
  location_id uuid references public.locations(id) on delete set null,
  reported_by uuid not null references auth.users(id) on delete restrict,
  reporter_personnel_id uuid references public.forge_personnel(id) on delete set null,
  description text not null check (char_length(trim(description)) > 0),
  immediate_action text,
  reported_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open','resolved','restart_authorized')),
  requires_jsa_revision boolean not null default false,
  resolution text,
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  restart_authorized_by uuid references auth.users(id) on delete set null,
  restart_authorized_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, report_number),
  foreign key (organization_id, jsa_id) references public.forge_jsas (organization_id, id) on delete set null (jsa_id),
  foreign key (organization_id, execution_id) references public.forge_jsa_executions (organization_id, id) on delete set null (execution_id),
  constraint forge_jsa_stop_work_resolution check (
    status = 'open' or (resolved_by is not null and resolved_at is not null and char_length(trim(coalesce(resolution, ''))) > 0)
  ),
  constraint forge_jsa_stop_work_restart check (
    status <> 'restart_authorized' or (restart_authorized_by is not null and restart_authorized_at is not null)
  )
);

create index if not exists forge_jsa_stop_work_reports_status_idx
  on public.forge_jsa_stop_work_reports (organization_id, status, reported_at desc);
create index if not exists forge_jsa_stop_work_reports_jsa_idx
  on public.forge_jsa_stop_work_reports (organization_id, jsa_id);

create table if not exists public.forge_jsa_field_hazard_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  jsa_id uuid not null,
  execution_id uuid,
  reported_by uuid not null references auth.users(id) on delete restrict,
  description text not null check (char_length(trim(description)) > 0),
  suggested_control text,
  invalidates_jsa boolean not null default false,
  status text not null default 'open' check (status in ('open','addressed','requires_revision','dismissed')),
  review_notes text,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (organization_id, jsa_id) references public.forge_jsas (organization_id, id) on delete cascade,
  foreign key (organization_id, execution_id) references public.forge_jsa_executions (organization_id, id) on delete cascade
);

create index if not exists forge_jsa_field_hazard_reports_idx
  on public.forge_jsa_field_hazard_reports (organization_id, status, created_at desc);

create table if not exists public.forge_jsa_corrective_action_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  jsa_id uuid not null,
  hazard_id uuid,
  stop_work_report_id uuid references public.forge_jsa_stop_work_reports(id) on delete set null,
  corrective_action_id uuid not null references public.forge_corrective_actions(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, jsa_id) references public.forge_jsas (organization_id, id) on delete cascade,
  foreign key (organization_id, hazard_id) references public.forge_jsa_hazards (organization_id, id) on delete set null (hazard_id),
  unique (organization_id, corrective_action_id)
);

create index if not exists forge_jsa_corrective_action_links_jsa_idx
  on public.forge_jsa_corrective_action_links (organization_id, jsa_id);

-- -----------------------------------------------------------------------------
-- 10. Tenant guards: every referenced record must belong to the row's organization
-- -----------------------------------------------------------------------------
create or replace function public.forge_jsa_lifecycle_bypassed()
returns boolean
language sql
stable
as $$
  select coalesce(current_setting('forge.jsa_lifecycle_bypass', true), 'off') = 'on'
$$;

-- Trigger args are (column, table) pairs. Tables listed as global may also hold null-organization rows.
create or replace function public.forge_jsa_enforce_tenant_refs()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  i integer := 0;
  v_column text;
  v_table text;
  v_value text;
  v_org uuid;
  v_found boolean;
begin
  while i < tg_nargs loop
    v_column := tg_argv[i];
    v_table := tg_argv[i + 1];
    v_value := to_jsonb(new) ->> v_column;

    if v_value is not null then
      execute format('select organization_id, true from public.%I where id = $1', v_table)
        into v_org, v_found
        using v_value::uuid;

      if v_found is not true then
        raise exception 'Referenced % record does not exist.', v_table using errcode = '23503';
      end if;

      if v_org is null and v_table in ('forge_jsa_templates', 'forge_jsa_regulatory_library', 'forge_jsa_ppe_types') then
        null;
      elsif v_org is distinct from new.organization_id then
        raise exception 'Cross-organization reference rejected on %.%.', tg_table_name, v_column using errcode = '42501';
      end if;
    end if;

    i := i + 2;
  end loop;

  return new;
end;
$$;

drop trigger if exists forge_jsas_tenant_refs on public.forge_jsas;
create trigger forge_jsas_tenant_refs
  before insert or update of location_id, division_id, department_id, work_area_id, equipment_id,
    template_id, prepared_by_personnel_id, supervisor_personnel_id
  on public.forge_jsas
  for each row execute function public.forge_jsa_enforce_tenant_refs(
    'location_id','locations','division_id','divisions','department_id','forge_departments',
    'work_area_id','forge_areas','equipment_id','forge_assets','template_id','forge_jsa_templates',
    'prepared_by_personnel_id','forge_personnel','supervisor_personnel_id','forge_personnel'
  );

drop trigger if exists forge_jsa_regulatory_references_tenant_refs on public.forge_jsa_regulatory_references;
create trigger forge_jsa_regulatory_references_tenant_refs
  before insert or update on public.forge_jsa_regulatory_references
  for each row execute function public.forge_jsa_enforce_tenant_refs('library_id','forge_jsa_regulatory_library');

drop trigger if exists forge_jsa_acknowledgments_tenant_refs on public.forge_jsa_acknowledgments;
create trigger forge_jsa_acknowledgments_tenant_refs
  before insert on public.forge_jsa_acknowledgments
  for each row execute function public.forge_jsa_enforce_tenant_refs('personnel_id','forge_personnel');

drop trigger if exists forge_jsa_assignments_tenant_refs on public.forge_jsa_assignments;
create trigger forge_jsa_assignments_tenant_refs
  before insert or update on public.forge_jsa_assignments
  for each row execute function public.forge_jsa_enforce_tenant_refs('personnel_id','forge_personnel');

drop trigger if exists forge_jsa_executions_00_tenant_refs on public.forge_jsa_executions;
-- "00" so the tenant check fires before the briefing guard (triggers run in name order).
create trigger forge_jsa_executions_00_tenant_refs
  before insert or update of jsa_id, location_id, lead_personnel_id, equipment_id on public.forge_jsa_executions
  for each row execute function public.forge_jsa_enforce_tenant_refs(
    'jsa_id','forge_jsas','location_id','locations','lead_personnel_id','forge_personnel','equipment_id','forge_assets'
  );

drop trigger if exists forge_jsa_stop_work_reports_tenant_refs on public.forge_jsa_stop_work_reports;
create trigger forge_jsa_stop_work_reports_tenant_refs
  before insert or update on public.forge_jsa_stop_work_reports
  for each row execute function public.forge_jsa_enforce_tenant_refs(
    'location_id','locations','reporter_personnel_id','forge_personnel'
  );

drop trigger if exists forge_jsa_corrective_action_links_tenant_refs on public.forge_jsa_corrective_action_links;
create trigger forge_jsa_corrective_action_links_tenant_refs
  before insert or update on public.forge_jsa_corrective_action_links
  for each row execute function public.forge_jsa_enforce_tenant_refs(
    'corrective_action_id','forge_corrective_actions','stop_work_report_id','forge_jsa_stop_work_reports'
  );

-- Append-only records.
create or replace function public.forge_jsa_reject_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception '% records are append-only.', tg_table_name using errcode = '42501';
end;
$$;

drop trigger if exists forge_jsa_approvals_append_only on public.forge_jsa_approvals;
create trigger forge_jsa_approvals_append_only
  before update or delete on public.forge_jsa_approvals
  for each row when (not public.forge_jsa_lifecycle_bypassed())
  execute function public.forge_jsa_reject_mutation();

drop trigger if exists forge_jsa_acknowledgments_append_only on public.forge_jsa_acknowledgments;
create trigger forge_jsa_acknowledgments_append_only
  before update or delete on public.forge_jsa_acknowledgments
  for each row when (not public.forge_jsa_lifecycle_bypassed())
  execute function public.forge_jsa_reject_mutation();

-- Acknowledgments only for revisions authorized for field use.
create or replace function public.forge_jsa_acknowledgments_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jsa public.forge_jsas%rowtype;
begin
  select * into v_jsa from public.forge_jsas where organization_id = new.organization_id and id = new.jsa_id;
  if not found then
    raise exception 'JSA revision not found.';
  end if;
  if not public.forge_jsa_lifecycle_bypassed() and v_jsa.authorized_for_field_use is not true then
    raise exception 'Only the current active, site-validated revision can be acknowledged.' using errcode = '42501';
  end if;
  if new.root_jsa_id is distinct from coalesce(v_jsa.parent_jsa_id, v_jsa.id) then
    raise exception 'Acknowledgment lineage does not match the JSA revision.';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_jsa_acknowledgments_guard on public.forge_jsa_acknowledgments;
create trigger forge_jsa_acknowledgments_guard
  before insert on public.forge_jsa_acknowledgments
  for each row execute function public.forge_jsa_acknowledgments_guard();

-- -----------------------------------------------------------------------------
-- 11. Server-side risk scoring (client-supplied scores are always overwritten)
-- -----------------------------------------------------------------------------
create or replace function public.forge_jsa_matrix_cell(
  p_matrix_id uuid,
  p_likelihood_key text,
  p_severity_key text
)
returns table (score integer, band_key text)
language sql
stable
security definer
set search_path = public
as $$
  select c.score, b.band_key
  from public.forge_risk_matrix_cells c
  join public.forge_risk_likelihood_levels l on l.id = c.likelihood_level_id
  join public.forge_risk_severity_levels s on s.id = c.severity_level_id
  join public.forge_risk_bands b on b.id = c.risk_band_id
  where c.risk_matrix_id = p_matrix_id
    and l.level_key = p_likelihood_key
    and s.level_key = p_severity_key
$$;

-- Level key for a 1..5 numeric rating (used by template instantiation).
create or replace function public.forge_jsa_level_key(p_matrix_id uuid, p_kind text, p_value integer)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_key text;
begin
  if p_value is null then
    return null;
  end if;
  if p_kind = 'likelihood' then
    select level_key into v_key from public.forge_risk_likelihood_levels
    where risk_matrix_id = p_matrix_id and numeric_value = p_value;
  else
    select level_key into v_key from public.forge_risk_severity_levels
    where risk_matrix_id = p_matrix_id and numeric_value = p_value;
  end if;
  if v_key is null then
    raise exception 'Risk matrix has no % level with value %.', p_kind, p_value;
  end if;
  return v_key;
end;
$$;

create or replace function public.forge_jsa_hazards_compute_risk()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_matrix uuid;
  v_score integer;
  v_band text;
begin
  select risk_matrix_id into v_matrix
  from public.forge_jsas
  where organization_id = new.organization_id and id = new.jsa_id;

  if (new.likelihood_key is null) <> (new.severity_key is null)
     or (new.residual_likelihood_key is null) <> (new.residual_severity_key is null)
     or (new.validated_likelihood_key is null) <> (new.validated_severity_key is null) then
    raise exception 'Likelihood and severity must be recorded together.' using errcode = '23514';
  end if;

  if v_matrix is null and coalesce(new.likelihood_key, new.residual_likelihood_key, new.validated_likelihood_key) is not null then
    raise exception 'JSA has no risk matrix; risk cannot be scored.';
  end if;

  new.risk_score := null; new.risk_band_key := null;
  if new.likelihood_key is not null then
    select c.score, c.band_key into v_score, v_band from public.forge_jsa_matrix_cell(v_matrix, new.likelihood_key, new.severity_key) c;
    if v_score is null then raise exception 'Invalid initial likelihood/severity for the risk matrix.'; end if;
    new.risk_score := v_score; new.risk_band_key := v_band;
  end if;

  v_score := null; v_band := null;
  new.residual_score := null; new.residual_band_key := null;
  if new.residual_likelihood_key is not null then
    select c.score, c.band_key into v_score, v_band from public.forge_jsa_matrix_cell(v_matrix, new.residual_likelihood_key, new.residual_severity_key) c;
    if v_score is null then raise exception 'Invalid residual likelihood/severity for the risk matrix.'; end if;
    new.residual_score := v_score; new.residual_band_key := v_band;
  end if;

  v_score := null; v_band := null;
  new.validated_score := null; new.validated_band_key := null;
  if new.validated_likelihood_key is not null then
    select c.score, c.band_key into v_score, v_band from public.forge_jsa_matrix_cell(v_matrix, new.validated_likelihood_key, new.validated_severity_key) c;
    if v_score is null then raise exception 'Invalid validated likelihood/severity for the risk matrix.'; end if;
    new.validated_score := v_score; new.validated_band_key := v_band;
    new.validation_status := 'validated';
  else
    new.validation_status := 'not_validated';
  end if;

  return new;
end;
$$;

drop trigger if exists forge_jsa_hazards_compute_risk on public.forge_jsa_hazards;
create trigger forge_jsa_hazards_compute_risk
  before insert or update on public.forge_jsa_hazards
  for each row execute function public.forge_jsa_hazards_compute_risk();

create or replace function public.forge_jsa_hazards_record_history()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.likelihood_key is distinct from old.likelihood_key or new.severity_key is distinct from old.severity_key then
    if new.likelihood_key is not null or tg_op = 'UPDATE' then
      insert into public.forge_jsa_risk_history (organization_id, jsa_id, hazard_id, phase, likelihood_key, severity_key, score, band_key, actor_user_id)
      values (new.organization_id, new.jsa_id, new.id, 'initial', new.likelihood_key, new.severity_key, new.risk_score, new.risk_band_key, coalesce(new.assessed_by, new.created_by));
    end if;
  end if;
  if tg_op = 'INSERT' or new.residual_likelihood_key is distinct from old.residual_likelihood_key or new.residual_severity_key is distinct from old.residual_severity_key then
    if new.residual_likelihood_key is not null or tg_op = 'UPDATE' then
      insert into public.forge_jsa_risk_history (organization_id, jsa_id, hazard_id, phase, likelihood_key, severity_key, score, band_key, actor_user_id)
      values (new.organization_id, new.jsa_id, new.id, 'residual', new.residual_likelihood_key, new.residual_severity_key, new.residual_score, new.residual_band_key, coalesce(new.assessed_by, new.created_by));
    end if;
  end if;
  if tg_op = 'INSERT' or new.validated_likelihood_key is distinct from old.validated_likelihood_key or new.validated_severity_key is distinct from old.validated_severity_key then
    if new.validated_likelihood_key is not null or tg_op = 'UPDATE' then
      insert into public.forge_jsa_risk_history (organization_id, jsa_id, hazard_id, phase, likelihood_key, severity_key, score, band_key, actor_user_id)
      values (new.organization_id, new.jsa_id, new.id, 'validated', new.validated_likelihood_key, new.validated_severity_key, new.validated_score, new.validated_band_key, coalesce(new.validated_by, new.assessed_by, new.created_by));
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists forge_jsa_hazards_record_history on public.forge_jsa_hazards;
create trigger forge_jsa_hazards_record_history
  after insert or update on public.forge_jsa_hazards
  for each row execute function public.forge_jsa_hazards_record_history();

-- -----------------------------------------------------------------------------
-- 12. Content immutability. Content is editable in draft / changes_requested; during
--     site_validation only validation fields (validated risk, control verification) change.
-- -----------------------------------------------------------------------------
create or replace function public.forge_jsa_reject_non_draft_content()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jsa_id uuid;
  v_status text;
  v_validation_cols text[];
begin
  if public.forge_jsa_lifecycle_bypassed() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  v_jsa_id := coalesce(new.jsa_id, old.jsa_id);
  select status into v_status from public.forge_jsas where id = v_jsa_id;

  -- Cascading delete of the parent revision itself.
  if v_status is null and tg_op = 'DELETE' then
    return old;
  end if;

  if v_status in ('draft', 'changes_requested') then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'UPDATE' and v_status = 'site_validation' then
    if tg_table_name = 'forge_jsa_hazards' then
      v_validation_cols := array['validated_likelihood_key','validated_severity_key','validated_score',
        'validated_band_key','validation_status','validation_notes','validated_by','validated_at','updated_at'];
    elsif tg_table_name = 'forge_jsa_controls' then
      v_validation_cols := array['control_status','verified_by','verified_at','verification_notes','updated_at'];
    end if;

    if v_validation_cols is not null
       and (to_jsonb(new) - v_validation_cols) = (to_jsonb(old) - v_validation_cols) then
      return new;
    end if;
  end if;

  raise exception 'JSA content can only be modified while the revision is a draft (current: %).', coalesce(v_status, 'missing')
    using errcode = '42501';
end;
$$;

drop trigger if exists forge_jsa_permit_requirements_draft_only on public.forge_jsa_permit_requirements;
create trigger forge_jsa_permit_requirements_draft_only
  before insert or update or delete on public.forge_jsa_permit_requirements
  for each row execute function public.forge_jsa_reject_non_draft_content();

drop trigger if exists forge_jsa_regulatory_references_draft_only on public.forge_jsa_regulatory_references;
create trigger forge_jsa_regulatory_references_draft_only
  before insert or update or delete on public.forge_jsa_regulatory_references
  for each row execute function public.forge_jsa_reject_non_draft_content();

-- -----------------------------------------------------------------------------
-- 13. Approval gates (authoritative, evaluated in the database)
-- -----------------------------------------------------------------------------
create or replace function public.forge_jsa_validation_checklist_keys()
returns text[]
language sql
immutable
as $$
  select array['equipment_inspection','sop_verification','exposure_assessment','control_verification',
               'rescue_capability','employee_qualifications','required_documentation','supporting_evidence',
               'permit_identification']
$$;

-- p_target: 'validation_complete' (leaving site validation) or 'approved'.
create or replace function public.forge_jsa_approval_blockers(
  p_organization_id uuid,
  p_jsa_id uuid,
  p_target text default 'approved'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_jsa public.forge_jsas%rowtype;
  v_settings public.forge_jsa_settings%rowtype;
  v_issues jsonb := '[]'::jsonb;
  v_count integer;
  v_key text;
  v_item jsonb;
  v_stage text;
begin
  select * into v_jsa from public.forge_jsas where organization_id = p_organization_id and id = p_jsa_id;
  if not found then
    return jsonb_build_array(jsonb_build_object('code', 'not_found', 'message', 'JSA not found.'));
  end if;

  select * into v_settings from public.forge_jsa_settings where organization_id = p_organization_id;
  if not found then
    v_settings.block_high_residual := true;
    v_settings.block_critical_residual := true;
    v_settings.additional_approval_stages := '[]'::jsonb;
  end if;

  if v_jsa.risk_matrix_id is null then
    v_issues := v_issues || jsonb_build_object('code', 'no_risk_matrix', 'message', 'A risk matrix must be assigned.');
  end if;

  select count(*) into v_count from public.forge_jsa_steps where organization_id = p_organization_id and jsa_id = p_jsa_id;
  if v_count = 0 then
    v_issues := v_issues || jsonb_build_object('code', 'no_steps', 'message', 'At least one job step is required.');
  end if;

  select count(*) into v_count from public.forge_jsa_steps s
  where s.organization_id = p_organization_id and s.jsa_id = p_jsa_id
    and not exists (select 1 from public.forge_jsa_hazards h where h.organization_id = p_organization_id and h.step_id = s.id);
  if v_count > 0 then
    v_issues := v_issues || jsonb_build_object('code', 'step_without_hazard', 'message', v_count || ' job step(s) have no hazard assessment.', 'count', v_count);
  end if;

  select count(*) into v_count from public.forge_jsa_hazards
  where organization_id = p_organization_id and jsa_id = p_jsa_id and risk_score is null;
  if v_count > 0 then
    v_issues := v_issues || jsonb_build_object('code', 'initial_risk_missing', 'message', v_count || ' hazard(s) are missing an initial risk assessment.', 'count', v_count);
  end if;

  select count(*) into v_count from public.forge_jsa_hazards
  where organization_id = p_organization_id and jsa_id = p_jsa_id and residual_score is null;
  if v_count > 0 then
    v_issues := v_issues || jsonb_build_object('code', 'residual_risk_missing', 'message', v_count || ' hazard(s) are missing a provisional residual risk assessment.', 'count', v_count);
  end if;

  select count(*) into v_count from public.forge_jsa_hazards
  where organization_id = p_organization_id and jsa_id = p_jsa_id and validated_score is null;
  if v_count > 0 then
    v_issues := v_issues || jsonb_build_object('code', 'validated_risk_missing', 'message', v_count || ' hazard(s) are missing a validated residual risk assessment.', 'count', v_count);
  end if;

  select count(*) into v_count from public.forge_jsa_hazards h
  where h.organization_id = p_organization_id and h.jsa_id = p_jsa_id
    and not exists (select 1 from public.forge_jsa_controls c where c.organization_id = p_organization_id and c.hazard_id = h.id);
  if v_count > 0 then
    v_issues := v_issues || jsonb_build_object('code', 'hazard_without_control', 'message', v_count || ' hazard(s) have no safety control.', 'count', v_count);
  end if;

  select count(*) into v_count from public.forge_jsa_controls
  where organization_id = p_organization_id and jsa_id = p_jsa_id
    and mandatory and (control_status = 'not_verified' or (verification_required and control_status <> 'verified'));
  if v_count > 0 then
    v_issues := v_issues || jsonb_build_object('code', 'mandatory_control_unverified', 'message', v_count || ' mandatory safeguard(s) are not verified in place.', 'count', v_count);
  end if;

  select count(*) into v_count from public.forge_jsa_hazards
  where organization_id = p_organization_id and jsa_id = p_jsa_id
    and ((validated_band_key = 'critical' and v_settings.block_critical_residual)
      or (validated_band_key = 'high' and v_settings.block_high_residual));
  if v_count > 0 then
    v_issues := v_issues || jsonb_build_object('code', 'residual_risk_unacceptable', 'message', v_count || ' hazard(s) have a High or Critical validated residual risk. Add controls before approval.', 'count', v_count);
  end if;

  select count(*) into v_count from public.forge_jsa_permit_requirements
  where organization_id = p_organization_id and jsa_id = p_jsa_id
    and required and char_length(trim(coalesce(verification_requirements, ''))) = 0;
  if v_count > 0 then
    v_issues := v_issues || jsonb_build_object('code', 'permit_verification_missing', 'message', v_count || ' required permit(s) have no verification requirement.', 'count', v_count);
  end if;

  if char_length(trim(coalesce(v_jsa.emergency_procedures, ''))) = 0 then
    v_issues := v_issues || jsonb_build_object('code', 'emergency_procedures_missing', 'message', 'Emergency procedures are required.');
  end if;

  if char_length(trim(coalesce(v_jsa.stop_work_criteria, ''))) = 0 then
    v_issues := v_issues || jsonb_build_object('code', 'stop_work_criteria_missing', 'message', 'Stop-work criteria are required.');
  end if;

  foreach v_key in array public.forge_jsa_validation_checklist_keys() loop
    v_item := v_jsa.site_validation_checklist -> v_key;
    if v_item is null
       or coalesce(v_item->>'status', '') not in ('complete', 'not_applicable')
       or (v_item->>'status' = 'not_applicable' and char_length(trim(coalesce(v_item->>'notes', ''))) = 0) then
      v_issues := v_issues || jsonb_build_object('code', 'validation_item_incomplete', 'message', 'Site validation item incomplete: ' || replace(v_key, '_', ' ') || '.', 'item', v_key);
    end if;
  end loop;

  if p_target = 'approved' then
    if v_jsa.validation_status <> 'validated' then
      v_issues := v_issues || jsonb_build_object('code', 'not_validated', 'message', 'Site-specific validation has not been completed.');
    end if;

    foreach v_stage in array array['supervisor_review', 'safety_manager_review'] loop
      if not exists (
        select 1 from public.forge_jsa_approvals a
        where a.organization_id = p_organization_id and a.jsa_id = p_jsa_id
          and a.review_cycle = v_jsa.review_cycle and a.approval_stage = v_stage and a.decision = 'approved'
      ) then
        v_issues := v_issues || jsonb_build_object('code', 'signature_missing', 'message', 'Signed approval missing: ' || replace(v_stage, '_', ' ') || '.', 'stage', v_stage);
      end if;
    end loop;

    for v_stage in select jsonb_array_elements_text(v_settings.additional_approval_stages) loop
      if not exists (
        select 1 from public.forge_jsa_approvals a
        where a.organization_id = p_organization_id and a.jsa_id = p_jsa_id
          and a.review_cycle = v_jsa.review_cycle and a.approval_stage = v_stage and a.decision = 'approved'
      ) then
        v_issues := v_issues || jsonb_build_object('code', 'signature_missing', 'message', 'Signed approval missing: ' || replace(v_stage, '_', ' ') || '.', 'stage', v_stage);
      end if;
    end loop;
  end if;

  return v_issues;
end;
$$;

revoke all on function public.forge_jsa_approval_blockers(uuid, uuid, text) from public;
grant execute on function public.forge_jsa_approval_blockers(uuid, uuid, text) to service_role;

-- Lifecycle guard on forge_jsas: immutability of non-draft content + gates on status changes.
create or replace function public.forge_jsas_lifecycle_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_content_cols text[] := array[
    'title','description','job_title','task_name','work_area','location_id','division_id','department_id',
    'work_area_id','equipment_id','job_classification','scope','authorized_personnel_requirements',
    'training_requirements_text','emergency_procedures','stop_work_criteria','site_validation_requirements',
    'risk_matrix_id','risk_matrix_version','version','parent_jsa_id','template_id','template_code',
    'template_revision','is_template','prepared_by_personnel_id','jsa_number','organization_id'
  ];
  v_validation_cols text[] := array['site_validation_checklist','validation_evidence','validation_status','validated_by','validated_at'];
  v_blockers jsonb;
begin
  if public.forge_jsa_lifecycle_bypassed() then
    return new;
  end if;

  -- 1) Immutability of what the caller changed.
  if old.status not in ('draft', 'changes_requested') then
    if (select jsonb_object_agg(k, to_jsonb(new) -> k) from unnest(v_content_cols) k)
       is distinct from (select jsonb_object_agg(k, to_jsonb(old) -> k) from unnest(v_content_cols) k) then
      raise exception 'Revision % is % and its content is immutable. Create a new revision to make changes.', old.revision_label, old.status
        using errcode = '42501';
    end if;
  end if;

  if old.status not in ('draft', 'changes_requested', 'site_validation') and new.status = old.status then
    if (select jsonb_object_agg(k, to_jsonb(new) -> k) from unnest(v_validation_cols) k)
       is distinct from (select jsonb_object_agg(k, to_jsonb(old) -> k) from unnest(v_validation_cols) k) then
      raise exception 'Site validation is locked once the revision leaves site validation.' using errcode = '42501';
    end if;
  end if;

  if new.status is not distinct from old.status then
    return new;
  end if;

  -- 2) Status change side effects and gates.
  if new.status = 'site_validation' then
    new.review_cycle := old.review_cycle + 1;
    new.submitted_at := now();
    new.validation_status := 'in_progress';
    new.validated_by := null;
    new.validated_at := null;
  elsif new.status in ('draft', 'changes_requested') then
    new.validation_status := 'not_validated';
    new.validated_by := null;
    new.validated_at := null;
  elsif new.status = 'supervisor_review' then
    if old.status <> 'site_validation' then
      raise exception 'Supervisor review follows site validation.' using errcode = '42501';
    end if;
    if new.validation_status <> 'validated' then
      raise exception 'Site-specific validation must be recorded before supervisor review.' using errcode = '42501';
    end if;
    v_blockers := public.forge_jsa_approval_blockers(new.organization_id, new.id, 'validation_complete');
    if jsonb_array_length(v_blockers) > 0 then
      raise exception 'JSA_APPROVAL_BLOCKED: %', (select string_agg(b->>'message', ' ') from jsonb_array_elements(v_blockers) b)
        using errcode = '42501';
    end if;
  elsif new.status = 'safety_manager_review' then
    if old.status <> 'supervisor_review' then
      raise exception 'Safety manager review follows supervisor review.' using errcode = '42501';
    end if;
  elsif new.status = 'approved' then
    if old.status not in ('safety_manager_review', 'suspended') then
      raise exception 'Approval requires the safety manager review stage (current: %).', old.status using errcode = '42501';
    end if;
    if old.status = 'safety_manager_review' then
      v_blockers := public.forge_jsa_approval_blockers(new.organization_id, new.id, 'approved');
      if jsonb_array_length(v_blockers) > 0 then
        raise exception 'JSA_APPROVAL_BLOCKED: %', (select string_agg(b->>'message', ' ') from jsonb_array_elements(v_blockers) b)
          using errcode = '42501';
      end if;
    end if;
  elsif new.status = 'active' then
    if new.validation_status <> 'validated' then
      raise exception 'Only site-validated revisions can become active.' using errcode = '42501';
    end if;
  elsif new.status = 'suspended' then
    new.suspended_at := now();
  elsif new.status = 'superseded' then
    new.superseded_at := coalesce(new.superseded_at, now());
  end if;

  if old.status = 'suspended' and new.status <> 'suspended' then
    new.suspended_reason := null;
  end if;

  return new;
end;
$$;

drop trigger if exists forge_jsas_lifecycle_guard on public.forge_jsas;
create trigger forge_jsas_lifecycle_guard
  before update on public.forge_jsas
  for each row execute function public.forge_jsas_lifecycle_guard();

-- Pre-job briefing gates: new briefings only against field-authorized revisions; work cannot
-- start (status 'active') until the briefing is verified and authorized.
create or replace function public.forge_jsa_executions_briefing_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_field_use boolean;
begin
  if public.forge_jsa_lifecycle_bypassed() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    select authorized_for_field_use into v_field_use from public.forge_jsas
    where organization_id = new.organization_id and id = new.jsa_id;
    if v_field_use is not true then
      raise exception 'Pre-job briefings require an active, site-validated JSA revision.' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.reassessment_required and new.authorization_status = 'authorized' then
    raise exception 'Additional hazards must be reassessed before the job can be authorized.' using errcode = '42501';
  end if;

  if new.status = 'active' and old.status is distinct from 'active' then
    if new.authorization_status <> 'authorized' then
      raise exception 'Job authorization is blocked until the pre-job briefing verification is complete.' using errcode = '42501';
    end if;
    select authorized_for_field_use into v_field_use from public.forge_jsas
    where organization_id = new.organization_id and id = new.jsa_id;
    if v_field_use is not true then
      raise exception 'The JSA revision is no longer authorized for field use.' using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists forge_jsa_executions_briefing_guard on public.forge_jsa_executions;
create trigger forge_jsa_executions_briefing_guard
  before insert or update on public.forge_jsa_executions
  for each row execute function public.forge_jsa_executions_briefing_guard();

-- A field hazard report on a briefing forces reassessment and blocks authorization.
create or replace function public.forge_jsa_field_hazard_reports_apply()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.execution_id is not null then
    if tg_op = 'INSERT' and new.status = 'open' then
      update public.forge_jsa_executions
      set reassessment_required = true,
          reassessment_reason = left('Additional hazard reported: ' || new.description, 500),
          authorization_status = 'blocked',
          updated_at = now()
      where organization_id = new.organization_id and id = new.execution_id;
    elsif tg_op = 'UPDATE' and new.status <> 'open' and old.status = 'open' then
      if new.status in ('addressed', 'dismissed') and not exists (
        select 1 from public.forge_jsa_field_hazard_reports r
        where r.organization_id = new.organization_id and r.execution_id = new.execution_id
          and r.id <> new.id and r.status in ('open', 'requires_revision')
      ) then
        update public.forge_jsa_executions
        set reassessment_required = false,
            reassessment_reason = null,
            authorization_status = 'pending',
            updated_at = now()
        where organization_id = new.organization_id and id = new.execution_id;
      end if;
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists forge_jsa_field_hazard_reports_apply on public.forge_jsa_field_hazard_reports;
create trigger forge_jsa_field_hazard_reports_apply
  after insert or update on public.forge_jsa_field_hazard_reports
  for each row execute function public.forge_jsa_field_hazard_reports_apply();

-- -----------------------------------------------------------------------------
-- 14. Workflow states and transitions (jsa.lifecycle v1, extended in place)
-- -----------------------------------------------------------------------------
do $$
declare
  v_def_id uuid;
begin
  select id into v_def_id from public.forge_workflow_definitions
  where organization_id is null and workflow_key = 'jsa.lifecycle' and version = 1;

  if v_def_id is null then
    raise exception 'jsa.lifecycle workflow definition is missing';
  end if;

  insert into public.forge_workflow_states (workflow_definition_id, state_key, name, sort_order, is_initial, is_terminal, locks_record)
  values
    (v_def_id, 'site_validation', 'Site Validation', 12, false, false, false),
    (v_def_id, 'supervisor_review', 'Supervisor Review', 14, false, false, true),
    (v_def_id, 'safety_manager_review', 'Safety Manager Review', 16, false, false, true),
    (v_def_id, 'changes_requested', 'Changes Requested', 18, false, false, false),
    (v_def_id, 'rejected', 'Rejected', 19, false, false, true),
    (v_def_id, 'suspended', 'Suspended', 45, false, false, true),
    (v_def_id, 'archived', 'Archived', 70, false, true, true)
  on conflict (workflow_definition_id, state_key) do update
  set name = excluded.name, sort_order = excluded.sort_order, is_terminal = excluded.is_terminal, locks_record = excluded.locks_record;

  update public.forge_workflow_states set locks_record = true
  where workflow_definition_id = v_def_id and state_key in ('approved', 'active', 'superseded');

  -- Legacy direct submit/approve no longer apply: submission goes to site validation.
  update public.forge_workflow_transitions
  set to_state_key = 'site_validation', name = 'Submit for Site Validation', updated_at = now()
  where workflow_definition_id = v_def_id and transition_key = 'submit';

  update public.forge_workflow_transitions
  set required_permission = 'jsa_jha.publish', name = 'Publish (Make Effective)', updated_at = now()
  where workflow_definition_id = v_def_id and transition_key = 'activate';

  -- Review-stage transitions carry rule_config.signature = true: they are performed through the
  -- signed review panel (forge_jsa_record_review_decision), not the generic action menu.
  insert into public.forge_workflow_transitions (
    workflow_definition_id, transition_key, name, from_state_key, to_state_key,
    required_permission, requires_comment, requires_confirmation, requires_approval, sort_order, rule_config
  ) values
    (v_def_id, 'resubmit', 'Resubmit for Site Validation', 'changes_requested', 'site_validation', 'jsa_jha.submit', false, false, false, 11, '{}'::jsonb),
    (v_def_id, 'complete_validation', 'Complete Site Validation', 'site_validation', 'supervisor_review', 'jsa_jha.validate', false, true, false, 12, '{"signature":true}'::jsonb),
    (v_def_id, 'return_from_validation', 'Return for Changes', 'site_validation', 'changes_requested', 'jsa_jha.validate', true, false, false, 13, '{"signature":true}'::jsonb),
    (v_def_id, 'supervisor_approve', 'Supervisor Approve', 'supervisor_review', 'safety_manager_review', 'jsa_jha.review', false, true, true, 14, '{"signature":true}'::jsonb),
    (v_def_id, 'supervisor_request_changes', 'Request Changes', 'supervisor_review', 'changes_requested', 'jsa_jha.review', true, false, false, 15, '{"signature":true}'::jsonb),
    (v_def_id, 'supervisor_reject', 'Reject', 'supervisor_review', 'rejected', 'jsa_jha.review', true, true, false, 16, '{"signature":true}'::jsonb),
    (v_def_id, 'safety_manager_approve', 'Safety Manager Approve', 'safety_manager_review', 'approved', 'jsa_jha.approve', false, true, true, 17, '{"signature":true}'::jsonb),
    (v_def_id, 'safety_manager_request_changes', 'Request Changes', 'safety_manager_review', 'changes_requested', 'jsa_jha.approve', true, false, false, 18, '{"signature":true}'::jsonb),
    (v_def_id, 'safety_manager_reject', 'Reject', 'safety_manager_review', 'rejected', 'jsa_jha.approve', true, true, false, 19, '{"signature":true}'::jsonb),
    (v_def_id, 'suspend', 'Suspend', 'active', 'suspended', 'jsa_jha.publish', true, true, false, 45, '{}'::jsonb),
    (v_def_id, 'reinstate', 'Reinstate (to Approved)', 'suspended', 'approved', 'jsa_jha.publish', true, true, false, 46, '{}'::jsonb),
    (v_def_id, 'archive_rejected', 'Archive', 'rejected', 'archived', 'jsa_jha.archive', true, true, false, 80, '{}'::jsonb),
    (v_def_id, 'archive_retired', 'Archive', 'retired', 'archived', 'jsa_jha.archive', true, true, false, 81, '{}'::jsonb),
    (v_def_id, 'archive_superseded', 'Archive', 'superseded', 'archived', 'jsa_jha.archive', true, true, false, 82, '{}'::jsonb)
  on conflict (workflow_definition_id, transition_key) do update
  set name = excluded.name, from_state_key = excluded.from_state_key, to_state_key = excluded.to_state_key,
      required_permission = excluded.required_permission, requires_comment = excluded.requires_comment,
      requires_confirmation = excluded.requires_confirmation, requires_approval = excluded.requires_approval,
      sort_order = excluded.sort_order, rule_config = excluded.rule_config, is_active = true, updated_at = now();
end;
$$;

insert into public.forge_lookup_options (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, v.option_key, v.label, v.description, v.sort_order, true, true
from public.forge_lookup_definitions d
join (values
  ('site_validation','Site Validation','Site-specific validation in progress.',12),
  ('supervisor_review','Supervisor Review','Awaiting supervisor review and signature.',14),
  ('safety_manager_review','Safety Manager Review','Awaiting safety manager review and signature.',16),
  ('changes_requested','Changes Requested','Returned to the author for changes.',18),
  ('rejected','Rejected','Rejected during review.',19),
  ('suspended','Suspended','Temporarily withdrawn from field use.',45),
  ('archived','Archived','Archived; retained for history.',70)
) as v(option_key, label, description, sort_order) on d.lookup_key = 'jsa_jha.status'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;

update public.forge_lookup_options o set description = 'Legacy review state (pre site-validation workflow).'
from public.forge_lookup_definitions d
where d.id = o.lookup_id and d.lookup_key = 'jsa_jha.status' and o.option_key = 'in_review';

insert into public.forge_lookup_definitions
  (lookup_key, feature_id, name, description, category, sort_order, tenant_can_rename, tenant_can_reorder, tenant_can_add_options, tenant_can_hide_core_options, tenant_can_delete_core_options)
select 'jsa_jha.permit_type', f.id, 'JSA Permit Type', 'Permits a JSA can require or conditionally require.', 'JSA / JHA', 129, true, true, true, false, false
from public.forge_feature_registry f where f.feature_key = 'jsa_jha'
on conflict (lookup_key) do update set name = excluded.name, description = excluded.description, updated_at = now();

insert into public.forge_lookup_options (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, v.k, v.l, v.d, v.s, true, true
from public.forge_lookup_definitions d
join (values
  ('confined_space','Confined Space Entry Permit','Permit-required confined space entry (Permits module).',10),
  ('hot_work','Hot Work Permit','Welding, cutting, grinding or other ignition sources (Permits module).',20),
  ('heights','Work at Heights Permit','Elevated work (Permits module).',30),
  ('electrical','Energized Electrical Work Permit','Energized electrical work (Permits module).',40),
  ('lockout_tagout','Lockout/Tagout Procedure','Equipment-specific energy control procedure (LOTO module).',50),
  ('bin_entry','Grain Bin Entry Permit','Bin, silo or tank entry authorization.',60),
  ('fumigation','Fumigation Permit / Plan','Fumigant application and re-entry authorization.',70),
  ('critical_lift','Critical Lift Plan','Crane, hoist or rigging lift plan.',80),
  ('line_break','Line Break Permit','Opening of process piping or pressurized systems.',90)
) as v(k, l, d, s) on d.lookup_key = 'jsa_jha.permit_type'
on conflict (lookup_id, option_key) do update set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;

-- -----------------------------------------------------------------------------
-- 15. Signed review decision (approval row + status change in one transaction)
-- -----------------------------------------------------------------------------
create or replace function public.forge_jsa_record_review_decision(
  p_organization_id uuid,
  p_jsa_id uuid,
  p_actor_user_id uuid,
  p_stage text,
  p_decision text,
  p_comments text,
  p_signature_method text,
  p_signature_name text,
  p_signature_data text,
  p_signature_reference text,
  p_expected_row_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jsa public.forge_jsas%rowtype;
  v_settings public.forge_jsa_settings%rowtype;
  v_to_status text;
  v_transition text;
  v_approval_id uuid;
  v_result jsonb;
  v_signed boolean;
begin
  select * into v_jsa from public.forge_jsas
  where organization_id = p_organization_id and id = p_jsa_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'JSA not found.');
  end if;

  if p_expected_row_version is not null and v_jsa.row_version is distinct from p_expected_row_version then
    return jsonb_build_object('ok', false, 'conflict', true, 'error', 'This JSA changed after you opened it. Refresh before continuing.');
  end if;

  select * into v_settings from public.forge_jsa_settings where organization_id = p_organization_id;

  if p_stage = 'site_validation' then
    if v_jsa.status <> 'site_validation' then
      return jsonb_build_object('ok', false, 'error', 'The JSA is not in site validation.');
    end if;
    if p_decision = 'validated' then
      v_to_status := 'supervisor_review'; v_transition := 'complete_validation';
    elsif p_decision = 'changes_requested' then
      v_to_status := 'changes_requested'; v_transition := 'return_from_validation';
    else
      return jsonb_build_object('ok', false, 'error', 'Invalid site validation decision.');
    end if;
  elsif p_stage in ('supervisor_review', 'safety_manager_review') then
    if v_jsa.status <> p_stage then
      return jsonb_build_object('ok', false, 'error', 'The JSA is not awaiting ' || replace(p_stage, '_', ' ') || '.');
    end if;
    if p_decision = 'approved' then
      v_to_status := case when p_stage = 'supervisor_review' then 'safety_manager_review' else 'approved' end;
      v_transition := case when p_stage = 'supervisor_review' then 'supervisor_approve' else 'safety_manager_approve' end;
    elsif p_decision = 'changes_requested' then
      v_to_status := 'changes_requested';
      v_transition := case when p_stage = 'supervisor_review' then 'supervisor_request_changes' else 'safety_manager_request_changes' end;
    elsif p_decision = 'rejected' then
      v_to_status := 'rejected';
      v_transition := case when p_stage = 'supervisor_review' then 'supervisor_reject' else 'safety_manager_reject' end;
    else
      return jsonb_build_object('ok', false, 'error', 'Invalid review decision.');
    end if;
  else
    -- Configured additional stage: signed approval recorded during safety manager review, no status change.
    if v_jsa.status <> 'safety_manager_review' then
      return jsonb_build_object('ok', false, 'error', 'Additional approval stages are signed during safety manager review.');
    end if;
    if not coalesce(v_settings.additional_approval_stages, '[]'::jsonb) ? p_stage then
      return jsonb_build_object('ok', false, 'error', 'Unknown approval stage.');
    end if;
    if p_decision <> 'approved' then
      return jsonb_build_object('ok', false, 'error', 'Additional stages record approvals only; use the safety manager review to return or reject.');
    end if;
    v_to_status := null;
  end if;

  v_signed := p_decision in ('validated', 'approved');

  begin
    if p_stage = 'site_validation' and p_decision = 'validated' then
      update public.forge_jsas
      set validation_status = 'validated', validated_by = p_actor_user_id, validated_at = now(), updated_at = now()
      where organization_id = p_organization_id and id = p_jsa_id;
    end if;

    insert into public.forge_jsa_approvals (
      organization_id, jsa_id, review_cycle, approval_stage, approver_user_id, decision, comments,
      from_status, to_status, signature_method, signature_name, signature_data, signature_reference, signed_at
    ) values (
      p_organization_id, p_jsa_id, v_jsa.review_cycle, p_stage, p_actor_user_id, p_decision,
      nullif(trim(coalesce(p_comments, '')), ''), v_jsa.status, coalesce(v_to_status, v_jsa.status),
      case when v_signed then p_signature_method end,
      case when v_signed then nullif(trim(coalesce(p_signature_name, '')), '') end,
      case when v_signed then p_signature_data end,
      case when v_signed then p_signature_reference end,
      case when v_signed then now() end
    )
    returning id into v_approval_id;

    if v_to_status is not null then
      v_result := public.forge_perform_jsa_version_transition(
        p_organization_id, p_jsa_id, v_jsa.status, v_to_status, v_transition, p_actor_user_id,
        nullif(trim(coalesce(p_comments, '')), ''), '{}'::jsonb,
        jsonb_build_object('source', 'jsa_review_decision', 'approval_id', v_approval_id, 'stage', p_stage, 'decision', p_decision),
        'jsa-review-' || p_jsa_id::text || '-' || v_jsa.review_cycle::text || '-' || p_stage || '-' || p_decision || '-' || v_jsa.row_version::text,
        null, false
      );
      if not coalesce((v_result->>'ok')::boolean, false) then
        raise exception 'JSA_REVIEW_FAILED: %', coalesce(v_result->>'error', 'Transition failed.');
      end if;
    end if;
  exception
    when others then
      return jsonb_build_object('ok', false, 'error', regexp_replace(sqlerrm, '^(JSA_APPROVAL_BLOCKED|JSA_REVIEW_FAILED): ', ''));
  end;

  insert into public.forge_creator_audit_log (actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value)
  values (p_actor_user_id, p_organization_id, 'jsa.review_decision', 'jsa', p_jsa_id,
    jsonb_build_object('status', v_jsa.status, 'review_cycle', v_jsa.review_cycle),
    jsonb_build_object('stage', p_stage, 'decision', p_decision, 'to_status', coalesce(v_to_status, v_jsa.status), 'approval_id', v_approval_id, 'signature', case when v_signed then '(signed)' end));

  return jsonb_build_object('ok', true, 'approval_id', v_approval_id, 'status', coalesce(v_to_status, v_jsa.status));
end;
$$;

revoke all on function public.forge_jsa_record_review_decision(uuid, uuid, uuid, text, text, text, text, text, text, text, bigint) from public;
grant execute on function public.forge_jsa_record_review_decision(uuid, uuid, uuid, text, text, text, text, text, text, text, bigint) to service_role;

-- -----------------------------------------------------------------------------
-- 16. Step reorder (atomic renumbering)
-- -----------------------------------------------------------------------------
create or replace function public.forge_jsa_reorder_steps(
  p_organization_id uuid,
  p_jsa_id uuid,
  p_step_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  select count(*) into v_count from public.forge_jsa_steps where organization_id = p_organization_id and jsa_id = p_jsa_id;
  if v_count <> coalesce(array_length(p_step_ids, 1), 0)
     or v_count <> (select count(distinct s) from unnest(p_step_ids) s)
     or exists (
       select 1 from unnest(p_step_ids) s
       where not exists (select 1 from public.forge_jsa_steps t where t.organization_id = p_organization_id and t.jsa_id = p_jsa_id and t.id = s)
     ) then
    return jsonb_build_object('ok', false, 'error', 'Step order must list every step of this JSA exactly once.');
  end if;

  update public.forge_jsa_steps set step_number = step_number + 100000
  where organization_id = p_organization_id and jsa_id = p_jsa_id;

  update public.forge_jsa_steps t
  set step_number = o.ord, sort_order = o.ord * 10, updated_at = now()
  from unnest(p_step_ids) with ordinality as o(step_id, ord)
  where t.organization_id = p_organization_id and t.jsa_id = p_jsa_id and t.id = o.step_id;

  return jsonb_build_object('ok', true, 'count', v_count);
end;
$$;

revoke all on function public.forge_jsa_reorder_steps(uuid, uuid, uuid[]) from public;
grant execute on function public.forge_jsa_reorder_steps(uuid, uuid, uuid[]) to service_role;

-- -----------------------------------------------------------------------------
-- 17. Template instantiation: copy a global or tenant template into an independent tenant draft
-- -----------------------------------------------------------------------------
create or replace function public.forge_jsa_text_list(p_value jsonb)
returns text
language sql
immutable
as $$
  select case
    when p_value is null or jsonb_typeof(p_value) = 'null' then null
    when jsonb_typeof(p_value) = 'string' then nullif(trim(p_value #>> '{}'), '')
    when jsonb_typeof(p_value) = 'array' then (
      select nullif(string_agg('- ' || trim(e.value), E'\n' order by e.ord), '')
      from jsonb_array_elements_text(p_value) with ordinality as e(value, ord)
      where char_length(trim(e.value)) > 0
    )
    else null
  end
$$;

create or replace function public.forge_jsa_instantiate_template(
  p_organization_id uuid,
  p_template_id uuid,
  p_actor_user_id uuid,
  p_risk_matrix_id uuid,
  p_overrides jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_template public.forge_jsa_templates%rowtype;
  v_matrix public.forge_risk_matrices%rowtype;
  v_content jsonb;
  v_jsa public.forge_jsas%rowtype;
  v_step jsonb;
  v_hazard jsonb;
  v_control jsonb;
  v_item jsonb;
  v_step_id uuid;
  v_hazard_id uuid;
  v_step_ord integer;
  v_hazard_ord integer;
  v_control_ord integer;
  v_steps integer := 0;
  v_hazards integer := 0;
  v_controls integer := 0;
  v_settings public.forge_jsa_settings%rowtype;
begin
  select * into v_template from public.forge_jsa_templates where id = p_template_id;
  if not found or (v_template.organization_id is not null and v_template.organization_id <> p_organization_id) then
    return jsonb_build_object('ok', false, 'error', 'Template not found.');
  end if;
  if v_template.retired_at is not null or v_template.status = 'retired' then
    return jsonb_build_object('ok', false, 'error', 'Retired templates cannot be copied.');
  end if;

  select * into v_matrix from public.forge_risk_matrices
  where id = p_risk_matrix_id and (organization_id = p_organization_id or organization_id is null) and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'An active risk matrix for this organization is required.');
  end if;

  select * into v_settings from public.forge_jsa_settings where organization_id = p_organization_id;
  v_content := v_template.content;

  insert into public.forge_jsas (
    organization_id, jsa_number, title, description, scope, job_classification, job_title, task_name,
    location_id, division_id, department_id, work_area_id, equipment_id,
    status, version, is_template, risk_matrix_id, risk_matrix_version,
    template_id, template_code, template_revision, source_type,
    authorized_personnel_requirements, training_requirements_text, emergency_procedures,
    stop_work_criteria, site_validation_requirements, review_frequency_days, owner_user_id,
    created_by, updated_by
  ) values (
    p_organization_id,
    public.next_forge_jsa_number(p_organization_id),
    coalesce(nullif(trim(p_overrides->>'title'), ''), v_template.title),
    v_template.description,
    v_template.scope,
    v_template.job_classification,
    v_template.job_classification,
    v_template.title,
    nullif(p_overrides->>'location_id', '')::uuid,
    nullif(p_overrides->>'division_id', '')::uuid,
    nullif(p_overrides->>'department_id', '')::uuid,
    nullif(p_overrides->>'work_area_id', '')::uuid,
    nullif(p_overrides->>'equipment_id', '')::uuid,
    'draft', 1, false, v_matrix.id, v_matrix.version,
    v_template.id, v_template.template_code, v_template.revision_number, 'template',
    public.forge_jsa_text_list(v_content->'authorized_personnel'),
    public.forge_jsa_text_list(v_content->'training_requirements'),
    public.forge_jsa_text_list(v_content->'emergency_procedures'),
    public.forge_jsa_text_list(v_content->'stop_work_criteria'),
    public.forge_jsa_text_list(v_content->'site_validation_requirements'),
    coalesce(v_settings.default_review_frequency_days, 365),
    p_actor_user_id,
    p_actor_user_id, p_actor_user_id
  )
  returning * into v_jsa;

  for v_step, v_step_ord in
    select e.value, e.ord from jsonb_array_elements(v_content->'steps') with ordinality as e(value, ord)
  loop
    insert into public.forge_jsa_steps (organization_id, jsa_id, step_number, title, description, sort_order, created_by)
    values (p_organization_id, v_jsa.id, v_step_ord, coalesce(nullif(trim(v_step->>'title'), ''), 'Step ' || v_step_ord),
            nullif(trim(coalesce(v_step->>'description', '')), ''), v_step_ord * 10, p_actor_user_id)
    returning id into v_step_id;
    v_steps := v_steps + 1;

    for v_hazard, v_hazard_ord in
      select e.value, e.ord from jsonb_array_elements(coalesce(v_step->'hazards', '[]'::jsonb)) with ordinality as e(value, ord)
    loop
      insert into public.forge_jsa_hazards (
        organization_id, jsa_id, step_id, hazard_description, category_key, potential_consequence,
        likelihood_key, severity_key, residual_likelihood_key, residual_severity_key, sort_order, created_by, assessed_by
      ) values (
        p_organization_id, v_jsa.id, v_step_id, v_hazard->>'description', nullif(v_hazard->>'category', ''),
        nullif(trim(coalesce(v_hazard->>'consequence', '')), ''),
        public.forge_jsa_level_key(v_matrix.id, 'likelihood', nullif(v_hazard#>>'{initial,likelihood}', '')::integer),
        public.forge_jsa_level_key(v_matrix.id, 'severity', nullif(v_hazard#>>'{initial,severity}', '')::integer),
        public.forge_jsa_level_key(v_matrix.id, 'likelihood', nullif(v_hazard#>>'{residual,likelihood}', '')::integer),
        public.forge_jsa_level_key(v_matrix.id, 'severity', nullif(v_hazard#>>'{residual,severity}', '')::integer),
        v_hazard_ord * 10, p_actor_user_id, p_actor_user_id
      )
      returning id into v_hazard_id;
      v_hazards := v_hazards + 1;

      for v_control, v_control_ord in
        select e.value, e.ord from jsonb_array_elements(coalesce(v_hazard->'controls', '[]'::jsonb)) with ordinality as e(value, ord)
      loop
        insert into public.forge_jsa_controls (
          organization_id, jsa_id, hazard_id, control_type, title, description, responsible_role,
          mandatory, verification_required, verification_method, sort_order, created_by
        ) values (
          p_organization_id, v_jsa.id, v_hazard_id, lower(coalesce(v_control->>'type', 'administrative')),
          left(v_control->>'description', 300),
          case when char_length(v_control->>'description') > 300 then v_control->>'description' end,
          nullif(trim(coalesce(v_control->>'responsible_role', '')), ''),
          coalesce((v_control->>'mandatory')::boolean, true),
          coalesce((v_control->>'verification_required')::boolean, false),
          nullif(trim(coalesce(v_control->>'verification_method', '')), ''),
          v_control_ord * 10, p_actor_user_id
        );
        v_controls := v_controls + 1;
      end loop;
    end loop;
  end loop;

  for v_item, v_step_ord in
    select e.value, e.ord from jsonb_array_elements(coalesce(v_content->'ppe', '[]'::jsonb)) with ordinality as e(value, ord)
  loop
    insert into public.forge_jsa_ppe_items (organization_id, jsa_id, label, required, ppe_type_key, conditional_requirement, inspection_requirements, sort_order, created_by)
    values (p_organization_id, v_jsa.id, coalesce(nullif(trim(v_item->>'requirement'), ''), v_item->>'type'),
            coalesce((v_item->>'mandatory')::boolean, true), nullif(v_item->>'type', ''),
            nullif(trim(coalesce(v_item->>'conditional', '')), ''), nullif(trim(coalesce(v_item->>'inspection', '')), ''),
            v_step_ord * 10, p_actor_user_id);
  end loop;

  for v_item, v_step_ord in
    select e.value, e.ord from jsonb_array_elements(coalesce(v_content->'permits', '[]'::jsonb)) with ordinality as e(value, ord)
  loop
    insert into public.forge_jsa_permit_requirements (organization_id, jsa_id, permit_type_key, required, conditional_requirement, verification_requirements, sort_order, created_by)
    values (p_organization_id, v_jsa.id, v_item->>'type', coalesce((v_item->>'required')::boolean, true),
            nullif(trim(coalesce(v_item->>'conditional', '')), ''), nullif(trim(coalesce(v_item->>'verification', '')), ''),
            v_step_ord * 10, p_actor_user_id)
    on conflict (organization_id, jsa_id, permit_type_key) do nothing;
  end loop;

  for v_item, v_step_ord in
    select e.value, e.ord from jsonb_array_elements(coalesce(v_content->'regulatory_references', '[]'::jsonb)) with ordinality as e(value, ord)
  loop
    insert into public.forge_jsa_regulatory_references (
      organization_id, jsa_id, library_id, regulatory_authority, standard_number, section_number, edition,
      applicability, facility_scope, description, source_url, verified_date, sort_order, created_by
    ) values (
      p_organization_id, v_jsa.id,
      (select l.id from public.forge_jsa_regulatory_library l
       where l.organization_id is null and l.regulatory_authority = v_item->>'authority'
         and l.standard_number = v_item->>'standard_number' and l.section_number is null limit 1),
      v_item->>'authority', v_item->>'standard_number', nullif(v_item->>'section_number', ''),
      nullif(v_item->>'edition', ''), nullif(v_item->>'applicability', ''),
      coalesce(nullif(v_item->>'facility_scope', ''), 'verify'), nullif(v_item->>'description', ''),
      nullif(v_item->>'source_url', ''), nullif(v_item->>'verified_date', '')::date,
      v_step_ord * 10, p_actor_user_id
    );
  end loop;

  insert into public.forge_jsa_activity (organization_id, jsa_id, activity_type, message, actor_user_id, metadata)
  values (p_organization_id, v_jsa.id, 'created_from_template',
          'Draft ' || v_jsa.jsa_number || ' created from template ' || v_template.template_code || ' rev ' || v_template.revision_number || '.',
          p_actor_user_id,
          jsonb_build_object('template_id', v_template.id, 'template_code', v_template.template_code,
                             'steps', v_steps, 'hazards', v_hazards, 'controls', v_controls));

  insert into public.forge_creator_audit_log (actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value)
  values (p_actor_user_id, p_organization_id, 'jsa.created_from_template', 'jsa', v_jsa.id,
          jsonb_build_object('template_id', v_template.id, 'template_code', v_template.template_code),
          jsonb_build_object('status', 'draft', 'steps', v_steps, 'hazards', v_hazards, 'controls', v_controls));

  return jsonb_build_object('ok', true, 'jsa_id', v_jsa.id, 'jsa_number', v_jsa.jsa_number,
                            'steps', v_steps, 'hazards', v_hazards, 'controls', v_controls);
end;
$$;

revoke all on function public.forge_jsa_instantiate_template(uuid, uuid, uuid, uuid, jsonb) from public;
grant execute on function public.forge_jsa_instantiate_template(uuid, uuid, uuid, uuid, jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- 18. forge_create_jsa_revision: carry all module sections into the new draft revision.
--     Validation results, approvals and acknowledgments are NOT copied: a new revision must be
--     re-validated, re-approved and re-acknowledged.
-- -----------------------------------------------------------------------------
create or replace function public.forge_create_jsa_revision(
  p_organization_id uuid,
  p_source_jsa_id uuid,
  p_actor_user_id uuid,
  p_change_summary text default null,
  p_idempotency_key text default null,
  p_fail_after text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source public.forge_jsas%rowtype;
  v_root_id uuid;
  v_next_version integer;
  v_jsa_number text;
  v_new public.forge_jsas%rowtype;
  v_existing_event_id uuid;
  v_step record;
  v_hazard record;
  v_new_step_id uuid;
  v_new_hazard_id uuid;
  v_step_map jsonb := '{}'::jsonb;
  v_hazard_map jsonb := '{}'::jsonb;
  v_activity_id bigint;
  v_audit_id bigint;
  v_revision_id uuid;
begin
  if p_organization_id is null or p_source_jsa_id is null or p_actor_user_id is null then
    return jsonb_build_object('ok', false, 'error', 'organization_id, source_jsa_id, and actor_user_id are required.');
  end if;

  select * into v_source from public.forge_jsas
  where organization_id = p_organization_id and id = p_source_jsa_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Source JSA not found.');
  end if;

  v_root_id := public.forge_jsa_lineage_root_id(p_source_jsa_id);

  perform 1 from public.forge_jsas where organization_id = p_organization_id and id = v_root_id for update;

  if p_idempotency_key is not null and length(trim(p_idempotency_key)) > 0 then
    select (metadata->>'revision_jsa_id')::uuid into v_existing_event_id
    from public.forge_jsa_activity
    where organization_id = p_organization_id and jsa_id = v_root_id
      and activity_type = 'revision_created' and metadata->>'idempotency_key' = p_idempotency_key
    order by created_at desc limit 1;
    if v_existing_event_id is not null then
      select * into v_new from public.forge_jsas where organization_id = p_organization_id and id = v_existing_event_id;
      if found then
        return jsonb_build_object('ok', true, 'duplicate', true, 'jsa_id', v_new.id, 'version', v_new.version,
          'status', v_new.status, 'root_jsa_id', v_root_id, 'jsa_number', v_new.jsa_number);
      end if;
    end if;
  end if;

  -- Only one open (pre-approval) revision per lineage.
  if exists (
    select 1 from public.forge_jsas j
    where j.organization_id = p_organization_id
      and (j.id = v_root_id or j.parent_jsa_id = v_root_id)
      and j.status in ('draft','site_validation','supervisor_review','safety_manager_review','changes_requested','in_review')
      and j.archived_at is null
  ) then
    return jsonb_build_object('ok', false, 'error', 'This JSA already has a revision in progress. Finish or archive it first.');
  end if;

  select coalesce(max(j.version), 0) + 1 into v_next_version
  from public.forge_jsas j
  where j.organization_id = p_organization_id and (j.id = v_root_id or j.parent_jsa_id = v_root_id);

  v_jsa_number := public.next_forge_jsa_number(p_organization_id);

  insert into public.forge_jsas (
    organization_id, jsa_number, title, description, job_title, task_name, work_area,
    location_id, division_id, department_id, work_area_id, equipment_id, prepared_by_personnel_id,
    supervisor_personnel_id, owner_user_id, effective_at, review_due_at, review_frequency_days,
    status, version, parent_jsa_id, is_template, risk_matrix_id, risk_matrix_version,
    template_id, template_code, template_revision, source_type, job_classification, scope,
    authorized_personnel_requirements, training_requirements_text, emergency_procedures,
    stop_work_criteria, site_validation_requirements, created_by, updated_by
  ) values (
    p_organization_id, v_jsa_number, v_source.title, v_source.description, v_source.job_title,
    v_source.task_name, v_source.work_area, v_source.location_id, v_source.division_id,
    v_source.department_id, v_source.work_area_id, v_source.equipment_id, v_source.prepared_by_personnel_id,
    v_source.supervisor_personnel_id, v_source.owner_user_id, null, v_source.review_due_at, v_source.review_frequency_days,
    'draft', v_next_version, v_root_id, false, v_source.risk_matrix_id, v_source.risk_matrix_version,
    v_source.template_id, v_source.template_code, v_source.template_revision, 'revision', v_source.job_classification, v_source.scope,
    v_source.authorized_personnel_requirements, v_source.training_requirements_text, v_source.emergency_procedures,
    v_source.stop_work_criteria, v_source.site_validation_requirements, p_actor_user_id, p_actor_user_id
  )
  returning * into v_new;

  if p_fail_after = 'after_jsa_insert' then
    raise exception 'NX02R_FORCED_FAILURE_AFTER_JSA_INSERT';
  end if;

  for v_step in
    select * from public.forge_jsa_steps where organization_id = p_organization_id and jsa_id = p_source_jsa_id
    order by sort_order, step_number
  loop
    insert into public.forge_jsa_steps (organization_id, jsa_id, step_number, title, description, sort_order, created_by)
    values (p_organization_id, v_new.id, v_step.step_number, v_step.title, v_step.description, v_step.sort_order, p_actor_user_id)
    returning id into v_new_step_id;
    v_step_map := v_step_map || jsonb_build_object(v_step.id::text, v_new_step_id::text);
  end loop;

  if p_fail_after = 'after_steps' then
    raise exception 'NX02R_FORCED_FAILURE_AFTER_STEPS';
  end if;

  for v_hazard in
    select * from public.forge_jsa_hazards where organization_id = p_organization_id and jsa_id = p_source_jsa_id
    order by sort_order, created_at
  loop
    v_new_step_id := nullif(v_step_map->>v_hazard.step_id::text, '')::uuid;
    if v_new_step_id is null then
      continue;
    end if;
    insert into public.forge_jsa_hazards (
      organization_id, jsa_id, step_id, hazard_description, category_key, potential_consequence,
      likelihood_key, severity_key, residual_likelihood_key, residual_severity_key,
      sort_order, created_by, assessed_by
    ) values (
      p_organization_id, v_new.id, v_new_step_id, v_hazard.hazard_description, v_hazard.category_key, v_hazard.potential_consequence,
      v_hazard.likelihood_key, v_hazard.severity_key, v_hazard.residual_likelihood_key, v_hazard.residual_severity_key,
      v_hazard.sort_order, p_actor_user_id, p_actor_user_id
    )
    returning id into v_new_hazard_id;
    v_hazard_map := v_hazard_map || jsonb_build_object(v_hazard.id::text, v_new_hazard_id::text);
  end loop;

  if p_fail_after = 'after_hazards' then
    raise exception 'NX02R_FORCED_FAILURE_AFTER_HAZARDS';
  end if;

  insert into public.forge_jsa_controls (
    organization_id, jsa_id, hazard_id, control_type, title, description, sort_order, created_by,
    responsible_role, mandatory, verification_required, verification_method, control_status
  )
  select p_organization_id, v_new.id, nullif(v_hazard_map->>c.hazard_id::text, '')::uuid,
         c.control_type, c.title, c.description, c.sort_order, p_actor_user_id,
         c.responsible_role, c.mandatory, c.verification_required, c.verification_method, 'proposed'
  from public.forge_jsa_controls c
  where c.organization_id = p_organization_id and c.jsa_id = p_source_jsa_id
    and nullif(v_hazard_map->>c.hazard_id::text, '') is not null;

  if p_fail_after = 'after_controls' then
    raise exception 'NX02R_FORCED_FAILURE_AFTER_CONTROLS';
  end if;

  insert into public.forge_jsa_ppe_items (organization_id, jsa_id, label, required, sort_order, created_by, ppe_type_key, conditional_requirement, inspection_requirements)
  select p_organization_id, v_new.id, p.label, p.required, p.sort_order, p_actor_user_id, p.ppe_type_key, p.conditional_requirement, p.inspection_requirements
  from public.forge_jsa_ppe_items p
  where p.organization_id = p_organization_id and p.jsa_id = p_source_jsa_id;

  insert into public.forge_jsa_training_requirements (organization_id, jsa_id, training_course_id, required, created_by)
  select p_organization_id, v_new.id, t.training_course_id, t.required, p_actor_user_id
  from public.forge_jsa_training_requirements t
  where t.organization_id = p_organization_id and t.jsa_id = p_source_jsa_id;

  insert into public.forge_jsa_permit_requirements (organization_id, jsa_id, permit_type_key, required, conditional_requirement, verification_requirements, sort_order, created_by)
  select p_organization_id, v_new.id, r.permit_type_key, r.required, r.conditional_requirement, r.verification_requirements, r.sort_order, p_actor_user_id
  from public.forge_jsa_permit_requirements r
  where r.organization_id = p_organization_id and r.jsa_id = p_source_jsa_id;

  insert into public.forge_jsa_regulatory_references (
    organization_id, jsa_id, library_id, regulatory_authority, standard_number, section_number, edition,
    applicability, facility_scope, description, source_url, verified_date, sort_order, created_by
  )
  select p_organization_id, v_new.id, r.library_id, r.regulatory_authority, r.standard_number, r.section_number, r.edition,
         r.applicability, r.facility_scope, r.description, r.source_url, r.verified_date, r.sort_order, p_actor_user_id
  from public.forge_jsa_regulatory_references r
  where r.organization_id = p_organization_id and r.jsa_id = p_source_jsa_id;

  insert into public.forge_jsa_revisions (organization_id, jsa_id, version_jsa_id, version, change_summary, created_by)
  values (p_organization_id, v_root_id, v_new.id, v_next_version, nullif(trim(coalesce(p_change_summary, '')), ''), p_actor_user_id)
  returning id into v_revision_id;

  if p_fail_after = 'after_lineage' then
    raise exception 'NX02R_FORCED_FAILURE_AFTER_LINEAGE';
  end if;

  insert into public.forge_jsa_activity (organization_id, jsa_id, activity_type, message, actor_user_id, metadata)
  values (p_organization_id, v_new.id, 'revision_created',
    'Revision ' || v_new.revision_label || ' created as draft from ' || v_source.jsa_number || '.',
    p_actor_user_id,
    jsonb_build_object('source_jsa_id', p_source_jsa_id, 'root_jsa_id', v_root_id, 'version', v_next_version,
      'revision_jsa_id', v_new.id, 'idempotency_key', p_idempotency_key,
      'change_summary', nullif(trim(coalesce(p_change_summary, '')), '')))
  returning id into v_activity_id;

  insert into public.forge_jsa_activity (organization_id, jsa_id, activity_type, message, actor_user_id, metadata)
  values (p_organization_id, v_root_id, 'revision_created',
    'Revision ' || v_new.revision_label || ' registered on lineage.', p_actor_user_id,
    jsonb_build_object('source_jsa_id', p_source_jsa_id, 'root_jsa_id', v_root_id, 'version', v_next_version,
      'revision_jsa_id', v_new.id, 'idempotency_key', p_idempotency_key));

  insert into public.forge_creator_audit_log (actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value)
  values (p_actor_user_id, p_organization_id, 'jsa.revision_created', 'jsa', v_new.id,
    jsonb_build_object('source_jsa_id', p_source_jsa_id, 'source_version', v_source.version),
    jsonb_build_object('version', v_next_version, 'status', 'draft', 'root_jsa_id', v_root_id))
  returning id into v_audit_id;

  return jsonb_build_object('ok', true, 'jsa_id', v_new.id, 'version', v_next_version, 'status', v_new.status,
    'root_jsa_id', v_root_id, 'jsa_number', v_new.jsa_number, 'revision_id', v_revision_id,
    'activity_id', v_activity_id, 'audit_id', v_audit_id, 'row_version', v_new.row_version);
end;
$$;

revoke all on function public.forge_create_jsa_revision(uuid, uuid, uuid, text, text, text) from public;
grant execute on function public.forge_create_jsa_revision(uuid, uuid, uuid, text, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 19. Row-level security and grants (reads for members; writes via service role + app authz)
-- -----------------------------------------------------------------------------
alter table public.forge_jsa_settings enable row level security;
drop policy if exists forge_jsa_settings_member_select on public.forge_jsa_settings;
create policy forge_jsa_settings_member_select on public.forge_jsa_settings for select to authenticated using (public.is_org_member(organization_id));
grant select on public.forge_jsa_settings to authenticated;
grant all on public.forge_jsa_settings to service_role;

alter table public.forge_jsa_permit_requirements enable row level security;
drop policy if exists forge_jsa_permit_requirements_member_select on public.forge_jsa_permit_requirements;
create policy forge_jsa_permit_requirements_member_select on public.forge_jsa_permit_requirements for select to authenticated using (public.is_org_member(organization_id));
grant select on public.forge_jsa_permit_requirements to authenticated;
grant all on public.forge_jsa_permit_requirements to service_role;

alter table public.forge_jsa_regulatory_references enable row level security;
drop policy if exists forge_jsa_regulatory_references_member_select on public.forge_jsa_regulatory_references;
create policy forge_jsa_regulatory_references_member_select on public.forge_jsa_regulatory_references for select to authenticated using (public.is_org_member(organization_id));
grant select on public.forge_jsa_regulatory_references to authenticated;
grant all on public.forge_jsa_regulatory_references to service_role;

alter table public.forge_jsa_approvals enable row level security;
drop policy if exists forge_jsa_approvals_member_select on public.forge_jsa_approvals;
create policy forge_jsa_approvals_member_select on public.forge_jsa_approvals for select to authenticated using (public.is_org_member(organization_id));
grant select on public.forge_jsa_approvals to authenticated;
grant all on public.forge_jsa_approvals to service_role;

alter table public.forge_jsa_acknowledgments enable row level security;
drop policy if exists forge_jsa_acknowledgments_member_select on public.forge_jsa_acknowledgments;
create policy forge_jsa_acknowledgments_member_select on public.forge_jsa_acknowledgments for select to authenticated using (public.is_org_member(organization_id));
grant select on public.forge_jsa_acknowledgments to authenticated;
grant all on public.forge_jsa_acknowledgments to service_role;

alter table public.forge_jsa_assignments enable row level security;
drop policy if exists forge_jsa_assignments_member_select on public.forge_jsa_assignments;
create policy forge_jsa_assignments_member_select on public.forge_jsa_assignments for select to authenticated using (public.is_org_member(organization_id));
grant select on public.forge_jsa_assignments to authenticated;
grant all on public.forge_jsa_assignments to service_role;

alter table public.forge_jsa_risk_history enable row level security;
drop policy if exists forge_jsa_risk_history_member_select on public.forge_jsa_risk_history;
create policy forge_jsa_risk_history_member_select on public.forge_jsa_risk_history for select to authenticated using (public.is_org_member(organization_id));
grant select on public.forge_jsa_risk_history to authenticated;
grant all on public.forge_jsa_risk_history to service_role;

alter table public.forge_jsa_stop_work_reports enable row level security;
drop policy if exists forge_jsa_stop_work_reports_member_select on public.forge_jsa_stop_work_reports;
create policy forge_jsa_stop_work_reports_member_select on public.forge_jsa_stop_work_reports for select to authenticated using (public.is_org_member(organization_id));
grant select on public.forge_jsa_stop_work_reports to authenticated;
grant all on public.forge_jsa_stop_work_reports to service_role;

alter table public.forge_jsa_field_hazard_reports enable row level security;
drop policy if exists forge_jsa_field_hazard_reports_member_select on public.forge_jsa_field_hazard_reports;
create policy forge_jsa_field_hazard_reports_member_select on public.forge_jsa_field_hazard_reports for select to authenticated using (public.is_org_member(organization_id));
grant select on public.forge_jsa_field_hazard_reports to authenticated;
grant all on public.forge_jsa_field_hazard_reports to service_role;

alter table public.forge_jsa_corrective_action_links enable row level security;
drop policy if exists forge_jsa_corrective_action_links_member_select on public.forge_jsa_corrective_action_links;
create policy forge_jsa_corrective_action_links_member_select on public.forge_jsa_corrective_action_links for select to authenticated using (public.is_org_member(organization_id));
grant select on public.forge_jsa_corrective_action_links to authenticated;
grant all on public.forge_jsa_corrective_action_links to service_role;

alter table public.forge_jsa_stop_work_sequences enable row level security;
grant all on public.forge_jsa_stop_work_sequences to service_role;

alter table public.forge_jsa_templates enable row level security;
drop policy if exists forge_jsa_templates_scoped_select on public.forge_jsa_templates;
create policy forge_jsa_templates_scoped_select on public.forge_jsa_templates for select to authenticated using (organization_id is null or public.is_org_member(organization_id));
grant select on public.forge_jsa_templates to authenticated;
grant all on public.forge_jsa_templates to service_role;

alter table public.forge_jsa_template_packages enable row level security;
drop policy if exists forge_jsa_template_packages_scoped_select on public.forge_jsa_template_packages;
create policy forge_jsa_template_packages_scoped_select on public.forge_jsa_template_packages for select to authenticated using (organization_id is null or public.is_org_member(organization_id));
grant select on public.forge_jsa_template_packages to authenticated;
grant all on public.forge_jsa_template_packages to service_role;

alter table public.forge_jsa_template_import_runs enable row level security;
drop policy if exists forge_jsa_template_import_runs_scoped_select on public.forge_jsa_template_import_runs;
create policy forge_jsa_template_import_runs_scoped_select on public.forge_jsa_template_import_runs for select to authenticated using (organization_id is null or public.is_org_member(organization_id));
grant select on public.forge_jsa_template_import_runs to authenticated;
grant all on public.forge_jsa_template_import_runs to service_role;

alter table public.forge_jsa_ppe_types enable row level security;
drop policy if exists forge_jsa_ppe_types_scoped_select on public.forge_jsa_ppe_types;
create policy forge_jsa_ppe_types_scoped_select on public.forge_jsa_ppe_types for select to authenticated using (organization_id is null or public.is_org_member(organization_id));
grant select on public.forge_jsa_ppe_types to authenticated;
grant all on public.forge_jsa_ppe_types to service_role;

alter table public.forge_jsa_regulatory_library enable row level security;
drop policy if exists forge_jsa_regulatory_library_scoped_select on public.forge_jsa_regulatory_library;
create policy forge_jsa_regulatory_library_scoped_select on public.forge_jsa_regulatory_library for select to authenticated using (organization_id is null or public.is_org_member(organization_id));
grant select on public.forge_jsa_regulatory_library to authenticated;
grant all on public.forge_jsa_regulatory_library to service_role;

alter table public.forge_jsa_industries enable row level security;
drop policy if exists forge_jsa_industries_read on public.forge_jsa_industries;
create policy forge_jsa_industries_read on public.forge_jsa_industries for select to authenticated using (true);
grant select on public.forge_jsa_industries to authenticated;
grant all on public.forge_jsa_industries to service_role;

alter table public.forge_jsa_template_categories enable row level security;
drop policy if exists forge_jsa_template_categories_read on public.forge_jsa_template_categories;
create policy forge_jsa_template_categories_read on public.forge_jsa_template_categories for select to authenticated using (true);
grant select on public.forge_jsa_template_categories to authenticated;
grant all on public.forge_jsa_template_categories to service_role;

grant usage, select on sequence public.forge_jsa_risk_history_id_seq to service_role;

revoke all on function public.forge_jsa_instantiate_template(uuid, uuid, uuid, uuid, jsonb) from public;
revoke all on function public.forge_jsa_matrix_cell(uuid, text, text) from public;
grant execute on function public.forge_jsa_matrix_cell(uuid, text, text) to service_role;
revoke all on function public.forge_jsa_level_key(uuid, text, integer) from public;
grant execute on function public.forge_jsa_level_key(uuid, text, integer) to service_role;

-- -----------------------------------------------------------------------------
-- 20. Navigation: "JSA Management" menu group
-- -----------------------------------------------------------------------------
update public.forge_experience_elements
set category = 'JSA Management', default_label = 'JSA Library', name = 'JSA Library', sort_order = 110,
    default_description = 'All job safety analyses and their revisions.', updated_at = now()
where element_key = 'nav.jsa_jha';

insert into public.forge_experience_elements (
  element_key, feature_id, element_type, name, default_label, default_description, route, component_key,
  category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode,
  can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings
)
select v.element_key, f.id, 'menu', v.label, v.label, v.description, v.route, v.component_key,
       'JSA Management', v.sort_order, true, 'configurable', 'presentation', 'presentation', 'preference',
       true, true, true, false, false,
       jsonb_build_object('route_live', true, 'required_permission', v.permission)
from (values
  ('nav.jsa_dashboard','Dashboard','JSA program status, risk and review overview.','/jsas/dashboard','jsa-dashboard',100,'jsa_jha.analytics_view'),
  ('nav.jsa_create','Create JSA','Author a new job safety analysis.','/jsas/create','jsa-create',120,'jsa_jha.create'),
  ('nav.jsa_templates','Industry Templates','Browse and copy industry JSA templates.','/jsas/templates','jsa-templates',130,'jsa_jha.view'),
  ('nav.jsa_assigned','Assigned JSAs','JSAs assigned to me for review and acknowledgment.','/jsas/assigned','jsa-assigned',140,'jsa_jha.acknowledge'),
  ('nav.jsa_briefings','Pre-Job Briefings','Pre-job safety briefings and crew acknowledgment.','/jsas/briefings','jsa-briefings',150,'jsa_jha.execute'),
  ('nav.jsa_acknowledgments','Employee Acknowledgments','Acknowledgment status of current JSA revisions.','/jsas/acknowledgments','jsa-acknowledgments',160,'jsa_jha.assign'),
  ('nav.jsa_approvals','Approval Queue','JSA revisions awaiting validation or review.','/jsas/approvals','jsa-approvals',170,'jsa_jha.view'),
  ('nav.jsa_corrective_actions','Corrective Actions','Corrective actions raised from JSAs and stop-work reports.','/jsas/corrective-actions','jsa-corrective-actions',180,'jsa_jha.view'),
  ('nav.jsa_stop_work','Stop-Work Reports','Stop-work reports and restart authorization.','/jsas/stop-work','jsa-stop-work',185,'jsa_jha.stopwork_report'),
  ('nav.jsa_reports','Reports','JSA documents, manuals and the master register.','/jsas/reports','jsa-reports',190,'jsa_jha.export'),
  ('nav.jsa_admin','Administration','JSA approval policy, review frequency and templates.','/jsas/admin','jsa-admin',200,'jsa_jha.settings_manage')
) as v(element_key, label, description, route, component_key, sort_order, permission)
join public.forge_feature_registry f on f.feature_key = 'jsa_jha'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();
