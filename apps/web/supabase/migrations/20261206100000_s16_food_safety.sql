-- Slice 16: Food Safety & Process Management.
--
-- A specialty program on the shared platform (parity matrix, "Known 2.0 additions"), structured after FSMA
-- Preventive Controls for Human Food (21 CFR 117 subpart C) with HACCP-style critical control points:
--
-- * Food safety plans per facility (location), versioned: products, process flow steps, hazard analysis and
--   preventive controls (CCPs / process, allergen, sanitation, supply-chain) with critical limits. An approved
--   plan is never edited: it is revised into a new version through an approved management-of-change record.
-- * Monitoring logs checked against the critical limits by the database. A reading outside the limits opens a
--   deviation (117.150 corrective action) and puts the lot it names on hold, in the same transaction.
-- * Verification records and records review (117.165), with reviewers who aren't the person who did the work.
-- * Lots (ingredient, packaging, WIP, finished) with genealogy, shipments, holds and mock / actual recall traces.
-- * Prerequisite programs: sanitation / allergen / pest schedules with completions (linked to Assets and LOTO),
--   environmental monitoring sites and swab results, and approved suppliers.
-- * Management of change for formulation, process, equipment, supplier and limit changes.
--
-- Same shape as slices 12–15: every table carries organization_id, RLS is on, signed-in users have no direct
-- access, and the server makes every permission and scope check. The guards below are the backstop: one
-- company, immutable records once reviewed / approved, separation of duties and the HACCP rules that must hold
-- whatever the application does.

-- ---------------------------------------------------------------------------
-- Feature, menu, CAPA source
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('food_safety', 'Food Safety', 'Food safety plans (FSMA preventive controls / HACCP), CCP monitoring, deviations, verification, lot traceability and recalls, prerequisite programs, environmental monitoring, suppliers and management of change.', 'Compliance', 'module', 'enabled', true, true, true, true, false, 170)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'food_safety'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.food_safety', f.id, 'menu', 'Food Safety', 'Food Safety', 'Food safety plans, CCP monitoring, lots and traceability, prerequisite programs and change control.', '/food-safety', 'food-safety', 'Compliance Programs', 170, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "food_safety.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'food_safety'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

insert into public.forge_lookup_options
  (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, 'food_safety', 'Food Safety', 'Originated from a food safety deviation, verification, sanitation or environmental monitoring result.', 105, true, true
from public.forge_lookup_definitions d
where d.lookup_key = 'corrective_actions.source_type'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;

-- ---------------------------------------------------------------------------
-- Settings and numbering
-- ---------------------------------------------------------------------------

create table if not exists public.forge_food_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  -- 117.165(a)(4): monitoring and corrective action records reviewed within 7 working days.
  records_review_days integer not null default 7 check (records_review_days between 1 and 7),
  monitoring_grace_minutes integer not null default 15 check (monitoring_grace_minutes between 0 and 240),
  warning_days integer not null default 14 check (warning_days between 1 and 90),
  mock_recall_target_minutes integer not null default 120 check (mock_recall_target_minutes between 15 and 1440),
  supplier_review_months integer not null default 12 check (supplier_review_months between 1 and 36),
  -- 117.170: reanalysis at least every 3 years.
  reanalysis_months integer not null default 36 check (reanalysis_months between 1 and 36),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.forge_food_sequences (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('plan', 'deviation', 'change', 'trace')),
  next_value integer not null default 1,
  primary key (organization_id, kind)
);

create or replace function public.next_forge_food_number(p_organization_id uuid, p_kind text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_number integer;
begin
  insert into public.forge_food_sequences (organization_id, kind, next_value)
  values (p_organization_id, p_kind, 2)
  on conflict (organization_id, kind)
  do update set next_value = public.forge_food_sequences.next_value + 1
  returning next_value - 1 into v_number;

  return case p_kind when 'plan' then 'FSP-' when 'deviation' then 'FSD-' when 'change' then 'MOC-' else 'TRC-' end || lpad(v_number::text, 6, '0');
end;
$$;

-- ---------------------------------------------------------------------------
-- Products and suppliers (company-wide)
-- ---------------------------------------------------------------------------

create table if not exists public.forge_food_products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  code text check (code is null or char_length(code) <= 60),
  description text check (description is null or char_length(description) <= 2000),
  intended_use text check (intended_use is null or char_length(intended_use) <= 1000),
  allergens text[] not null default '{}'
    check (allergens <@ array['milk', 'eggs', 'fish', 'crustacean_shellfish', 'tree_nuts', 'peanuts', 'wheat', 'soybeans', 'sesame']::text[]),
  shelf_life_days integer check (shelf_life_days is null or shelf_life_days between 1 and 3650),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_food_products_name_idx on public.forge_food_products (organization_id, lower(name)) where archived_at is null;
create unique index if not exists forge_food_products_code_idx on public.forge_food_products (organization_id, code) where code is not null and archived_at is null;

create table if not exists public.forge_food_suppliers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  contact_name text check (contact_name is null or char_length(contact_name) <= 120),
  contact_email text check (contact_email is null or (char_length(contact_email) <= 254 and contact_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$')),
  contact_phone text check (contact_phone is null or char_length(contact_phone) <= 40),
  materials text check (materials is null or char_length(materials) <= 1000),
  risk_level text not null default 'medium' check (risk_level in ('low', 'medium', 'high')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'conditional', 'suspended', 'disapproved')),
  status_reason text check (status_reason is null or char_length(status_reason) <= 500),
  status_changed_by uuid references auth.users(id) on delete set null,
  status_changed_at timestamptz,
  approved_on date,
  next_review_on date,
  notes text check (notes is null or char_length(notes) <= 5000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_food_suppliers_reason check (status not in ('suspended', 'disapproved', 'conditional') or status_reason is not null)
);

create unique index if not exists forge_food_suppliers_name_idx on public.forge_food_suppliers (organization_id, lower(name)) where archived_at is null;

-- ---------------------------------------------------------------------------
-- Food safety plans (versioned per family), steps, hazards, controls
-- ---------------------------------------------------------------------------

create table if not exists public.forge_food_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid not null references public.locations(id),
  -- Every version of a plan shares the family id (the first version's id) and the plan number.
  plan_family_id uuid not null,
  version integer not null default 1 check (version between 1 and 999),
  plan_number text not null,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  scope_description text check (scope_description is null or char_length(scope_description) <= 5000),
  status text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'superseded', 'retired')),
  -- The preventive controls qualified individual who prepared / oversaw the plan (117.126(a)(2)).
  pcqi_user_id uuid references auth.users(id) on delete set null,
  -- The management-of-change record a revision came from.
  change_id uuid,
  submitted_by uuid references auth.users(id) on delete set null,
  submitted_at timestamptz,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  reanalysis_due_on date,
  retired_reason text check (retired_reason is null or char_length(retired_reason) <= 500),
  return_reason text check (return_reason is null or char_length(return_reason) <= 1000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_food_plans_approval check (status not in ('approved', 'superseded') or (approved_by is not null and approved_at is not null)),
  constraint forge_food_plans_separation check (approved_by is null or submitted_by is null or approved_by <> submitted_by),
  constraint forge_food_plans_retired check (status <> 'retired' or retired_reason is not null)
);

create unique index if not exists forge_food_plans_version_idx on public.forge_food_plans (plan_family_id, version);
-- One approved version per family, and one version being worked on.
create unique index if not exists forge_food_plans_approved_idx on public.forge_food_plans (plan_family_id) where status = 'approved';
create unique index if not exists forge_food_plans_open_idx on public.forge_food_plans (plan_family_id) where status in ('draft', 'in_review');
create index if not exists forge_food_plans_org_idx on public.forge_food_plans (organization_id, location_id, status);

create table if not exists public.forge_food_plan_products (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_id uuid not null references public.forge_food_plans(id) on delete cascade,
  product_id uuid not null references public.forge_food_products(id),
  primary key (plan_id, product_id)
);

create table if not exists public.forge_food_process_steps (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_id uuid not null references public.forge_food_plans(id) on delete cascade,
  sequence integer not null check (sequence between 1 and 999),
  name text not null check (char_length(btrim(name)) between 1 and 160),
  step_type text not null check (step_type in ('receiving', 'storage', 'preparation', 'processing', 'kill_step', 'cooling', 'packaging', 'labeling', 'inspection', 'shipping', 'other')),
  description text check (description is null or char_length(description) <= 2000),
  created_at timestamptz not null default now(),
  unique (plan_id, sequence)
);

create table if not exists public.forge_food_hazards (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_id uuid not null references public.forge_food_plans(id) on delete cascade,
  step_id uuid not null references public.forge_food_process_steps(id) on delete cascade,
  hazard_type text not null check (hazard_type in ('biological', 'chemical', 'physical', 'radiological', 'allergen')),
  description text not null check (char_length(btrim(description)) between 1 and 500),
  severity text not null check (severity in ('low', 'medium', 'high')),
  likelihood text not null check (likelihood in ('low', 'medium', 'high')),
  requires_control boolean not null default false,
  justification text not null check (char_length(btrim(justification)) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index if not exists forge_food_hazards_plan_idx on public.forge_food_hazards (plan_id, step_id);

create table if not exists public.forge_food_controls (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_id uuid not null references public.forge_food_plans(id) on delete cascade,
  step_id uuid not null references public.forge_food_process_steps(id) on delete cascade,
  hazard_id uuid references public.forge_food_hazards(id) on delete set null,
  control_type text not null check (control_type in ('ccp', 'process', 'allergen', 'sanitation', 'supply_chain', 'other')),
  code text not null check (char_length(code) between 1 and 30),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  measure_type text not null default 'numeric' check (measure_type in ('numeric', 'pass_fail')),
  parameter text check (parameter is null or char_length(parameter) <= 120),
  unit text check (unit is null or char_length(unit) <= 30),
  critical_min numeric(14, 4),
  critical_max numeric(14, 4),
  monitoring_procedure text not null check (char_length(btrim(monitoring_procedure)) between 1 and 3000),
  frequency_minutes integer not null check (frequency_minutes between 1 and 43200),
  corrective_action_procedure text check (corrective_action_procedure is null or char_length(corrective_action_procedure) <= 3000),
  verification_procedure text check (verification_procedure is null or char_length(verification_procedure) <= 3000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint forge_food_controls_limits check (measure_type <> 'numeric' or critical_min is not null or critical_max is not null),
  constraint forge_food_controls_limit_order check (critical_min is null or critical_max is null or critical_min <= critical_max),
  constraint forge_food_controls_ccp check (control_type <> 'ccp' or (corrective_action_procedure is not null and verification_procedure is not null))
);

create unique index if not exists forge_food_controls_code_idx on public.forge_food_controls (plan_id, upper(code));
create index if not exists forge_food_controls_step_idx on public.forge_food_controls (plan_id, step_id);

-- ---------------------------------------------------------------------------
-- Lots, genealogy, shipments, traces
-- ---------------------------------------------------------------------------

create table if not exists public.forge_food_lots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid not null references public.locations(id),
  lot_number text not null check (lot_number ~ '^[A-Z0-9][A-Z0-9._/-]{0,59}$'),
  lot_type text not null check (lot_type in ('ingredient', 'packaging', 'wip', 'finished')),
  product_id uuid references public.forge_food_products(id),
  material_name text check (material_name is null or char_length(material_name) <= 200),
  supplier_id uuid references public.forge_food_suppliers(id),
  supplier_lot_number text check (supplier_lot_number is null or char_length(supplier_lot_number) <= 60),
  quantity numeric(14, 3) not null check (quantity > 0),
  unit text not null check (char_length(btrim(unit)) between 1 and 20),
  produced_on date not null,
  expires_on date,
  status text not null default 'pending' check (status in ('pending', 'released', 'on_hold', 'rejected', 'destroyed')),
  status_reason text check (status_reason is null or char_length(status_reason) <= 1000),
  status_changed_by uuid references auth.users(id) on delete set null,
  status_changed_at timestamptz,
  notes text check (notes is null or char_length(notes) <= 2000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_food_lots_identity check (
    (lot_type in ('finished', 'wip')) = (product_id is not null)
    and (lot_type in ('ingredient', 'packaging')) = (material_name is not null)
  ),
  constraint forge_food_lots_ingredient_supplier check (lot_type <> 'ingredient' or supplier_id is not null),
  constraint forge_food_lots_dates check (expires_on is null or expires_on >= produced_on),
  constraint forge_food_lots_hold_reason check (status not in ('on_hold', 'rejected', 'destroyed') or status_reason is not null)
);

create unique index if not exists forge_food_lots_number_idx on public.forge_food_lots (organization_id, lot_number);
create index if not exists forge_food_lots_status_idx on public.forge_food_lots (organization_id, location_id, status);

create table if not exists public.forge_food_lot_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  input_lot_id uuid not null references public.forge_food_lots(id),
  output_lot_id uuid not null references public.forge_food_lots(id),
  quantity numeric(14, 3) check (quantity is null or quantity > 0),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint forge_food_lot_links_not_self check (input_lot_id <> output_lot_id),
  unique (input_lot_id, output_lot_id)
);

create index if not exists forge_food_lot_links_output_idx on public.forge_food_lot_links (output_lot_id);

create table if not exists public.forge_food_shipments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lot_id uuid not null references public.forge_food_lots(id),
  customer_name text not null check (char_length(btrim(customer_name)) between 1 and 200),
  shipped_on date not null,
  quantity numeric(14, 3) not null check (quantity > 0),
  unit text not null check (char_length(btrim(unit)) between 1 and 20),
  reference text check (reference is null or char_length(reference) <= 80),
  destination text check (destination is null or char_length(destination) <= 300),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references auth.users(id) on delete set null,
  void_reason text check (void_reason is null or char_length(void_reason) <= 500),
  constraint forge_food_shipments_void check ((voided_at is null) = (void_reason is null))
);

create index if not exists forge_food_shipments_lot_idx on public.forge_food_shipments (lot_id);

create table if not exists public.forge_food_trace_exercises (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  trace_number text not null,
  kind text not null check (kind in ('mock', 'actual')),
  start_lot_id uuid not null references public.forge_food_lots(id),
  direction text not null check (direction in ('forward', 'backward', 'both')),
  started_at timestamptz not null default now(),
  started_by uuid references auth.users(id) on delete set null,
  completed_at timestamptz,
  completed_by uuid references auth.users(id) on delete set null,
  -- Point-in-time evidence: what the trace found when it was completed.
  lot_ids uuid[] not null default '{}',
  summary jsonb,
  target_minutes integer not null check (target_minutes between 15 and 1440),
  within_target boolean,
  notes text check (notes is null or char_length(notes) <= 3000),
  created_at timestamptz not null default now(),
  constraint forge_food_trace_complete check ((completed_at is null) = (summary is null) and (completed_at is null) = (within_target is null))
);

create unique index if not exists forge_food_trace_number_idx on public.forge_food_trace_exercises (organization_id, trace_number);

-- ---------------------------------------------------------------------------
-- Monitoring, deviations, verification
-- ---------------------------------------------------------------------------

create table if not exists public.forge_food_monitoring_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_id uuid not null references public.forge_food_plans(id),
  control_id uuid not null references public.forge_food_controls(id),
  location_id uuid not null references public.locations(id),
  lot_id uuid references public.forge_food_lots(id),
  recorded_at timestamptz not null default now(),
  recorded_by uuid references auth.users(id) on delete set null,
  numeric_value numeric(14, 4),
  passed boolean,
  -- Set by the guard from the control's limits; never trusted from the caller.
  within_limits boolean not null default false,
  notes text check (notes is null or char_length(notes) <= 1000),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  voided_at timestamptz,
  voided_by uuid references auth.users(id) on delete set null,
  void_reason text check (void_reason is null or char_length(void_reason) <= 500),
  created_at timestamptz not null default now(),
  constraint forge_food_logs_value check ((numeric_value is null) <> (passed is null)),
  constraint forge_food_logs_review check ((reviewed_at is null) = (reviewed_by is null)),
  constraint forge_food_logs_void check ((voided_at is null) = (void_reason is null)),
  constraint forge_food_logs_reviewer check (reviewed_by is null or recorded_by is null or reviewed_by <> recorded_by)
);

create index if not exists forge_food_logs_control_idx on public.forge_food_monitoring_logs (control_id, recorded_at desc);
create index if not exists forge_food_logs_review_idx on public.forge_food_monitoring_logs (organization_id, location_id) where reviewed_at is null and voided_at is null;

create table if not exists public.forge_food_deviations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  deviation_number text not null,
  plan_id uuid not null references public.forge_food_plans(id),
  control_id uuid references public.forge_food_controls(id),
  monitoring_log_id uuid unique references public.forge_food_monitoring_logs(id),
  location_id uuid not null references public.locations(id),
  detected_at timestamptz not null default now(),
  detected_by uuid references auth.users(id) on delete set null,
  description text not null check (char_length(btrim(description)) between 1 and 3000),
  immediate_action text check (immediate_action is null or char_length(immediate_action) <= 3000),
  status text not null default 'open' check (status in ('open', 'corrected', 'closed', 'voided')),
  disposition text not null default 'pending'
    check (disposition in ('pending', 'hold', 'released_after_evaluation', 'reworked', 'diverted', 'destroyed', 'not_applicable')),
  root_cause text check (root_cause is null or char_length(root_cause) <= 3000),
  corrective_action text check (corrective_action is null or char_length(corrective_action) <= 3000),
  prevent_recurrence text check (prevent_recurrence is null or char_length(prevent_recurrence) <= 3000),
  reanalysis_needed boolean not null default false,
  corrected_by uuid references auth.users(id) on delete set null,
  corrected_at timestamptz,
  closed_by uuid references auth.users(id) on delete set null,
  closed_at timestamptz,
  void_reason text check (void_reason is null or char_length(void_reason) <= 500),
  voided_by uuid references auth.users(id) on delete set null,
  voided_at timestamptz,
  capa_id uuid references public.forge_corrective_actions(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_food_deviations_correction check (
    status not in ('corrected', 'closed')
    or (root_cause is not null and corrective_action is not null and prevent_recurrence is not null and corrected_by is not null
        and disposition not in ('pending', 'hold'))
  ),
  constraint forge_food_deviations_closed check (status <> 'closed' or (closed_by is not null and closed_at is not null)),
  -- The records review of a corrective action is done by someone other than the person who recorded it.
  constraint forge_food_deviations_separation check (closed_by is null or corrected_by is null or closed_by <> corrected_by),
  constraint forge_food_deviations_void check ((status = 'voided') = (void_reason is not null))
);

create unique index if not exists forge_food_deviations_number_idx on public.forge_food_deviations (organization_id, deviation_number);
create index if not exists forge_food_deviations_status_idx on public.forge_food_deviations (organization_id, location_id, status);

create table if not exists public.forge_food_deviation_lots (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  deviation_id uuid not null references public.forge_food_deviations(id) on delete cascade,
  lot_id uuid not null references public.forge_food_lots(id),
  primary key (deviation_id, lot_id)
);

create index if not exists forge_food_deviation_lots_lot_idx on public.forge_food_deviation_lots (lot_id);

create table if not exists public.forge_food_verifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_id uuid not null references public.forge_food_plans(id),
  control_id uuid references public.forge_food_controls(id),
  location_id uuid not null references public.locations(id),
  verification_type text not null
    check (verification_type in ('records_review', 'calibration', 'product_testing', 'environmental_monitoring', 'validation', 'reanalysis', 'internal_audit', 'observation')),
  performed_on date not null,
  performed_by uuid references auth.users(id) on delete set null,
  acceptable boolean not null,
  findings text check (findings is null or char_length(findings) <= 3000),
  capa_id uuid references public.forge_corrective_actions(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint forge_food_verifications_findings check (acceptable or findings is not null)
);

create index if not exists forge_food_verifications_plan_idx on public.forge_food_verifications (plan_id, performed_on desc);

-- ---------------------------------------------------------------------------
-- Prerequisite programs: schedules, completions, environmental monitoring
-- ---------------------------------------------------------------------------

create table if not exists public.forge_food_programs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid not null references public.locations(id),
  program_type text not null
    check (program_type in ('sanitation', 'allergen', 'environmental_monitoring', 'pest_control', 'glass_brittle_plastic', 'water', 'hygiene', 'maintenance', 'other')),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  description text check (description is null or char_length(description) <= 3000),
  owner_user_id uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_food_programs_org_idx on public.forge_food_programs (organization_id, location_id);

create table if not exists public.forge_food_program_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  program_id uuid not null references public.forge_food_programs(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  area text check (area is null or char_length(area) <= 200),
  procedure text check (procedure is null or char_length(procedure) <= 5000),
  frequency_days integer not null check (frequency_days between 1 and 366),
  next_due_on date not null,
  asset_id uuid references public.forge_assets(id) on delete set null,
  loto_procedure_id uuid references public.forge_loto_procedures(id) on delete set null,
  requires_verification boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_food_program_tasks_due_idx on public.forge_food_program_tasks (organization_id, next_due_on) where archived_at is null;

create table if not exists public.forge_food_task_completions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  task_id uuid not null references public.forge_food_program_tasks(id) on delete cascade,
  completed_on date not null,
  completed_by uuid references auth.users(id) on delete set null,
  passed boolean not null,
  pre_op_check boolean not null default false,
  notes text check (notes is null or char_length(notes) <= 2000),
  verified_by uuid references auth.users(id) on delete set null,
  verified_at timestamptz,
  capa_id uuid references public.forge_corrective_actions(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint forge_food_completions_notes check (passed or notes is not null),
  constraint forge_food_completions_verify check ((verified_by is null) = (verified_at is null)),
  constraint forge_food_completions_separation check (verified_by is null or completed_by is null or verified_by <> completed_by)
);

create index if not exists forge_food_completions_task_idx on public.forge_food_task_completions (task_id, completed_on desc);

create table if not exists public.forge_food_emp_sites (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  program_id uuid not null references public.forge_food_programs(id) on delete cascade,
  site_code text not null check (char_length(site_code) between 1 and 30),
  zone integer not null check (zone between 1 and 4),
  description text not null check (char_length(btrim(description)) between 1 and 300),
  tests text[] not null
    check (cardinality(tests) > 0 and tests <@ array['listeria_spp', 'listeria_monocytogenes', 'salmonella', 'enterobacteriaceae', 'apc', 'atp', 'allergen_swab', 'other']::text[]),
  frequency_days integer not null check (frequency_days between 1 and 366),
  next_due_on date not null,
  atp_limit numeric(12, 2) check (atp_limit is null or atp_limit > 0),
  created_by uuid references auth.users(id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  constraint forge_food_emp_sites_atp check (not ('atp' = any (tests)) or atp_limit is not null)
);

create unique index if not exists forge_food_emp_sites_code_idx on public.forge_food_emp_sites (program_id, site_code) where archived_at is null;

create table if not exists public.forge_food_emp_samples (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  site_id uuid not null references public.forge_food_emp_sites(id) on delete cascade,
  test text not null check (test in ('listeria_spp', 'listeria_monocytogenes', 'salmonella', 'enterobacteriaceae', 'apc', 'atp', 'allergen_swab', 'other')),
  sampled_at timestamptz not null default now(),
  sampled_by uuid references auth.users(id) on delete set null,
  lab_reference text check (lab_reference is null or char_length(lab_reference) <= 80),
  result text not null default 'pending' check (result in ('pending', 'negative', 'positive')),
  value numeric(14, 2),
  resulted_at timestamptz,
  resulted_by uuid references auth.users(id) on delete set null,
  capa_id uuid references public.forge_corrective_actions(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint forge_food_emp_samples_result check ((result = 'pending') = (resulted_at is null))
);

create index if not exists forge_food_emp_samples_site_idx on public.forge_food_emp_samples (site_id, sampled_at desc);

-- ---------------------------------------------------------------------------
-- Management of change
-- ---------------------------------------------------------------------------

create table if not exists public.forge_food_changes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  change_number text not null,
  location_id uuid not null references public.locations(id),
  plan_id uuid references public.forge_food_plans(id),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  change_type text not null check (change_type in ('formulation', 'process_step', 'critical_limit', 'equipment', 'supplier', 'packaging', 'facility', 'other')),
  description text not null check (char_length(btrim(description)) between 1 and 5000),
  reason text not null check (char_length(btrim(reason)) between 1 and 3000),
  risk_assessment text check (risk_assessment is null or char_length(risk_assessment) <= 5000),
  impact text not null check (impact in ('none', 'low', 'high')),
  requires_plan_revision boolean not null default false,
  temporary boolean not null default false,
  expires_on date,
  target_date date,
  status text not null default 'draft' check (status in ('draft', 'submitted', 'approved', 'rejected', 'implemented', 'verified', 'canceled')),
  requested_by uuid references auth.users(id) on delete set null,
  submitted_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_reason text check (decision_reason is null or char_length(decision_reason) <= 2000),
  revision_plan_id uuid references public.forge_food_plans(id),
  implemented_by uuid references auth.users(id) on delete set null,
  implemented_at timestamptz,
  verified_by uuid references auth.users(id) on delete set null,
  verified_at timestamptz,
  verification_notes text check (verification_notes is null or char_length(verification_notes) <= 3000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_food_changes_plan check (not requires_plan_revision or plan_id is not null),
  constraint forge_food_changes_temporary check (not temporary or expires_on is not null),
  constraint forge_food_changes_high check (impact <> 'high' or risk_assessment is not null),
  constraint forge_food_changes_separation check (decided_by is null or requested_by is null or decided_by <> requested_by),
  constraint forge_food_changes_decided check (status not in ('approved', 'rejected', 'implemented', 'verified') or (decided_by is not null and decided_at is not null)),
  constraint forge_food_changes_verified check (status <> 'verified' or (verified_by is not null and verification_notes is not null))
);

create unique index if not exists forge_food_changes_number_idx on public.forge_food_changes (organization_id, change_number);
create index if not exists forge_food_changes_status_idx on public.forge_food_changes (organization_id, location_id, status);

alter table public.forge_food_plans drop constraint if exists forge_food_plans_change_fk;
alter table public.forge_food_plans add constraint forge_food_plans_change_fk foreign key (change_id) references public.forge_food_changes(id);

-- ---------------------------------------------------------------------------
-- Activity (record timelines)
-- ---------------------------------------------------------------------------

create table if not exists public.forge_food_activity (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  resource_type text not null check (resource_type in ('plan', 'deviation', 'lot', 'supplier', 'program', 'change', 'trace', 'product')),
  resource_id uuid not null,
  activity_type text not null check (char_length(activity_type) between 1 and 80),
  message text not null check (char_length(message) between 1 and 1000),
  actor_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists forge_food_activity_resource_idx on public.forge_food_activity (resource_type, resource_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

create or replace function public.forge_food_location_in_org(p_location uuid, p_org uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.locations l where l.id = p_location and l.organization_id = p_org)
$$;

create or replace function public.forge_food_active_member(p_user uuid, p_org uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.organization_memberships m where m.organization_id = p_org and m.user_id = p_user and m.is_active)
$$;

/** Content of a plan (products, steps, hazards, controls) can only change while the plan is a draft. */
create or replace function public.forge_food_plan_content_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_row record;
  v_plan record;
  v_check record;
begin
  v_row := case when tg_op = 'DELETE' then old else new end;

  select id, organization_id, status into v_plan from public.forge_food_plans where id = v_row.plan_id;

  -- A cascade from deleting a draft plan or a whole company.
  if tg_op = 'DELETE' and (v_plan.id is null or not exists (select 1 from public.organizations o where o.id = old.organization_id)) then
    return old;
  end if;

  if v_plan.id is null or v_plan.organization_id is distinct from v_row.organization_id then
    raise exception 'Food safety records must stay in one company.' using errcode = '23514';
  end if;

  if v_plan.status <> 'draft' then
    raise exception 'An approved or submitted food safety plan can''t be changed. Revise it through a management-of-change record.' using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' and new.plan_id <> old.plan_id then
    raise exception 'Plan content can''t move to another plan.' using errcode = '42501';
  end if;

  if tg_op <> 'DELETE' then
    if tg_table_name = 'forge_food_plan_products' then
      if not exists (select 1 from public.forge_food_products p where p.id = new.product_id and p.organization_id = new.organization_id) then
        raise exception 'Food safety records must stay in one company.' using errcode = '23514';
      end if;
    elsif tg_table_name = 'forge_food_hazards' then
      if not exists (select 1 from public.forge_food_process_steps s where s.id = new.step_id and s.plan_id = new.plan_id) then
        raise exception 'The hazard''s step must belong to the same plan.' using errcode = '23514';
      end if;
    elsif tg_table_name = 'forge_food_controls' then
      if not exists (select 1 from public.forge_food_process_steps s where s.id = new.step_id and s.plan_id = new.plan_id) then
        raise exception 'The control''s step must belong to the same plan.' using errcode = '23514';
      end if;
      if new.hazard_id is not null and not exists (select 1 from public.forge_food_hazards h where h.id = new.hazard_id and h.plan_id = new.plan_id) then
        raise exception 'The control''s hazard must belong to the same plan.' using errcode = '23514';
      end if;
    end if;
  end if;

  return v_row;
end;
$$;

create or replace function public.forge_food_plan_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not public.forge_food_location_in_org(new.location_id, new.organization_id) then
    raise exception 'Food safety records must stay in one company.' using errcode = '23514';
  end if;

  if new.pcqi_user_id is not null and (tg_op = 'INSERT' or new.pcqi_user_id is distinct from old.pcqi_user_id)
     and not public.forge_food_active_member(new.pcqi_user_id, new.organization_id) then
    raise exception 'The PCQI must be an active member of the company.' using errcode = '23514';
  end if;

  if new.change_id is not null and not exists (select 1 from public.forge_food_changes c where c.id = new.change_id and c.organization_id = new.organization_id) then
    raise exception 'Food safety records must stay in one company.' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'A new plan starts as a draft.' using errcode = '42501';
    end if;
    if new.version > 1 and not exists (
      select 1 from public.forge_food_plans p where p.plan_family_id = new.plan_family_id and p.organization_id = new.organization_id and p.version = new.version - 1
    ) then
      raise exception 'A plan revision must follow the previous version of the same plan.' using errcode = '23514';
    end if;
    return new;
  end if;

  if new.organization_id <> old.organization_id or new.plan_family_id <> old.plan_family_id or new.version <> old.version or new.plan_number <> old.plan_number then
    raise exception 'A plan''s identity can''t change.' using errcode = '42501';
  end if;

  if old.status <> 'draft' and (
    new.title is distinct from old.title or new.scope_description is distinct from old.scope_description
    or new.location_id is distinct from old.location_id or new.pcqi_user_id is distinct from old.pcqi_user_id
    or new.change_id is distinct from old.change_id
  ) then
    raise exception 'An approved or submitted food safety plan can''t be changed. Revise it through a management-of-change record.' using errcode = '42501';
  end if;

  if new.status <> old.status and not (
    (old.status = 'draft' and new.status in ('in_review', 'retired'))
    or (old.status = 'in_review' and new.status in ('draft', 'approved'))
    or (old.status = 'approved' and new.status in ('retired', 'superseded'))
  ) then
    raise exception 'A % plan can''t become %.', old.status, new.status using errcode = '42501';
  end if;

  if old.status in ('superseded', 'retired') and to_jsonb(new) - 'updated_at' - 'updated_by' <> to_jsonb(old) - 'updated_at' - 'updated_by' then
    raise exception 'A superseded or retired plan is a closed record.' using errcode = '42501';
  end if;

  return new;
end;
$$;

/** Everything else: one company, linked records valid, and records that only ever move forward. */
create or replace function public.forge_food_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_org uuid;
  v_status text;
  v_type text;
  v_control record;
  v_plan record;
begin
  if tg_table_name = 'forge_food_lots' then
    if not public.forge_food_location_in_org(new.location_id, new.organization_id)
       or (new.product_id is not null and not exists (select 1 from public.forge_food_products p where p.id = new.product_id and p.organization_id = new.organization_id))
       or (new.supplier_id is not null and not exists (select 1 from public.forge_food_suppliers s where s.id = new.supplier_id and s.organization_id = new.organization_id)) then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and (new.lot_number <> old.lot_number or new.lot_type <> old.lot_type or new.organization_id <> old.organization_id) then
      raise exception 'A lot''s number and type can''t change.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and old.status = 'destroyed' and new.status <> 'destroyed' then
      raise exception 'A destroyed lot can''t come back into use.' using errcode = '42501';
    end if;
    return new;

  elsif tg_table_name = 'forge_food_lot_links' then
    if tg_op = 'UPDATE' then
      raise exception 'Genealogy links can''t be edited.' using errcode = '42501';
    end if;
    if (select count(*) from public.forge_food_lots l where l.id in (new.input_lot_id, new.output_lot_id) and l.organization_id = new.organization_id) <> 2 then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    -- No lot may become an ingredient of itself.
    if exists (
      with recursive downstream(lot_id) as (
        select new.output_lot_id
        union
        select k.output_lot_id from public.forge_food_lot_links k join downstream d on k.input_lot_id = d.lot_id
      )
      select 1 from downstream where lot_id = new.input_lot_id
    ) then
      raise exception 'That link would make a lot an ingredient of itself.' using errcode = '23514';
    end if;
    return new;

  elsif tg_table_name = 'forge_food_shipments' then
    if tg_op = 'UPDATE' then
      if old.voided_at is not null or new.voided_at is null
         or (to_jsonb(new) - 'voided_at' - 'voided_by' - 'void_reason') <> (to_jsonb(old) - 'voided_at' - 'voided_by' - 'void_reason') then
        raise exception 'A shipment can only be voided, once.' using errcode = '42501';
      end if;
      return new;
    end if;
    select organization_id, status, lot_type into v_org, v_status, v_type from public.forge_food_lots where id = new.lot_id;
    if v_org is distinct from new.organization_id then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    if v_status <> 'released' or v_type not in ('finished', 'wip') then
      raise exception 'Only released finished or WIP product can ship.' using errcode = '23514';
    end if;
    return new;

  elsif tg_table_name = 'forge_food_monitoring_logs' then
    if tg_op = 'UPDATE' then
      if (to_jsonb(new) - 'reviewed_at' - 'reviewed_by' - 'voided_at' - 'voided_by' - 'void_reason')
           <> (to_jsonb(old) - 'reviewed_at' - 'reviewed_by' - 'voided_at' - 'voided_by' - 'void_reason')
         or (old.reviewed_at is not null and (new.reviewed_at is distinct from old.reviewed_at or new.reviewed_by is distinct from old.reviewed_by))
         or (old.voided_at is not null and (new.voided_at is distinct from old.voided_at or new.void_reason is distinct from old.void_reason)) then
        raise exception 'A monitoring record can''t be changed. Void it with a reason and record it again.' using errcode = '42501';
      end if;
      return new;
    end if;
    select c.id, c.plan_id, c.organization_id, c.measure_type, c.critical_min, c.critical_max, c.active into v_control
    from public.forge_food_controls c where c.id = new.control_id;
    select p.id, p.organization_id, p.status, p.location_id into v_plan from public.forge_food_plans p where p.id = new.plan_id;
    if v_control.id is null or v_plan.id is null or v_control.organization_id <> new.organization_id or v_plan.organization_id <> new.organization_id
       or v_control.plan_id <> v_plan.id or v_plan.location_id <> new.location_id
       or (new.lot_id is not null and not exists (select 1 from public.forge_food_lots l where l.id = new.lot_id and l.organization_id = new.organization_id)) then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    if v_plan.status <> 'approved' or not v_control.active then
      raise exception 'Monitoring is recorded against an active control of the approved plan.' using errcode = '23514';
    end if;
    if v_control.measure_type = 'numeric' then
      if new.numeric_value is null then
        raise exception 'This control needs a measured value.' using errcode = '23514';
      end if;
      new.within_limits := (v_control.critical_min is null or new.numeric_value >= v_control.critical_min)
                       and (v_control.critical_max is null or new.numeric_value <= v_control.critical_max);
    else
      if new.passed is null then
        raise exception 'This control needs pass or fail.' using errcode = '23514';
      end if;
      new.within_limits := new.passed;
    end if;
    new.reviewed_at := null;
    new.reviewed_by := null;
    return new;

  elsif tg_table_name = 'forge_food_deviations' then
    if not exists (select 1 from public.forge_food_plans p where p.id = new.plan_id and p.organization_id = new.organization_id and p.location_id = new.location_id)
       or (new.control_id is not null and not exists (select 1 from public.forge_food_controls c where c.id = new.control_id and c.plan_id = new.plan_id))
       or (new.monitoring_log_id is not null and not exists (select 1 from public.forge_food_monitoring_logs m where m.id = new.monitoring_log_id and m.organization_id = new.organization_id))
       or (new.capa_id is not null and not exists (select 1 from public.forge_corrective_actions a where a.id = new.capa_id and a.organization_id = new.organization_id)) then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' then
      if old.status in ('closed', 'voided') and (to_jsonb(new) - 'capa_id' - 'updated_at') <> (to_jsonb(old) - 'capa_id' - 'updated_at') then
        raise exception 'A closed or voided deviation is a closed record.' using errcode = '42501';
      end if;
      if new.deviation_number <> old.deviation_number or new.plan_id <> old.plan_id or new.monitoring_log_id is distinct from old.monitoring_log_id then
        raise exception 'A deviation''s identity can''t change.' using errcode = '42501';
      end if;
      if new.status <> old.status and not (
        (old.status = 'open' and new.status in ('corrected', 'voided'))
        or (old.status = 'corrected' and new.status in ('closed', 'open'))
      ) then
        raise exception 'A % deviation can''t become %.', old.status, new.status using errcode = '42501';
      end if;
    end if;
    return new;

  elsif tg_table_name = 'forge_food_deviation_lots' then
    if not exists (select 1 from public.forge_food_deviations d where d.id = new.deviation_id and d.organization_id = new.organization_id)
       or not exists (select 1 from public.forge_food_lots l where l.id = new.lot_id and l.organization_id = new.organization_id) then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    return new;

  elsif tg_table_name = 'forge_food_verifications' then
    if tg_op = 'UPDATE' and ((to_jsonb(new) - 'capa_id') <> (to_jsonb(old) - 'capa_id') or old.capa_id is not null) then
      raise exception 'A verification record can''t be changed.' using errcode = '42501';
    end if;
    if not exists (select 1 from public.forge_food_plans p where p.id = new.plan_id and p.organization_id = new.organization_id and p.location_id = new.location_id)
       or (new.control_id is not null and not exists (select 1 from public.forge_food_controls c where c.id = new.control_id and c.plan_id = new.plan_id))
       or (new.capa_id is not null and not exists (select 1 from public.forge_corrective_actions a where a.id = new.capa_id and a.organization_id = new.organization_id)) then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    return new;

  elsif tg_table_name = 'forge_food_programs' then
    if not public.forge_food_location_in_org(new.location_id, new.organization_id) then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    if new.owner_user_id is not null and (tg_op = 'INSERT' or new.owner_user_id is distinct from old.owner_user_id)
       and not public.forge_food_active_member(new.owner_user_id, new.organization_id) then
      raise exception 'The owner must be an active member of the company.' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and new.program_type <> old.program_type then
      raise exception 'A program''s type can''t change.' using errcode = '42501';
    end if;
    return new;

  elsif tg_table_name = 'forge_food_program_tasks' then
    if not exists (select 1 from public.forge_food_programs p where p.id = new.program_id and p.organization_id = new.organization_id)
       or (new.asset_id is not null and not exists (select 1 from public.forge_assets a where a.id = new.asset_id and a.organization_id = new.organization_id))
       or (new.loto_procedure_id is not null and not exists (select 1 from public.forge_loto_procedures l where l.id = new.loto_procedure_id and l.organization_id = new.organization_id)) then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and new.program_id <> old.program_id then
      raise exception 'A task can''t move to another program.' using errcode = '42501';
    end if;
    return new;

  elsif tg_table_name = 'forge_food_task_completions' then
    if tg_op = 'UPDATE' then
      if (to_jsonb(new) - 'verified_by' - 'verified_at' - 'capa_id') <> (to_jsonb(old) - 'verified_by' - 'verified_at' - 'capa_id')
         or (old.verified_at is not null and new.verified_at is distinct from old.verified_at)
         or (old.capa_id is not null and new.capa_id is distinct from old.capa_id) then
        raise exception 'A completion record can''t be changed.' using errcode = '42501';
      end if;
    end if;
    if not exists (select 1 from public.forge_food_program_tasks t where t.id = new.task_id and t.organization_id = new.organization_id)
       or (new.capa_id is not null and not exists (select 1 from public.forge_corrective_actions a where a.id = new.capa_id and a.organization_id = new.organization_id)) then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    return new;

  elsif tg_table_name = 'forge_food_emp_sites' then
    if not exists (select 1 from public.forge_food_programs p where p.id = new.program_id and p.organization_id = new.organization_id and p.program_type = 'environmental_monitoring') then
      raise exception 'Swab sites belong to an environmental monitoring program in the same company.' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and new.program_id <> old.program_id then
      raise exception 'A site can''t move to another program.' using errcode = '42501';
    end if;
    return new;

  elsif tg_table_name = 'forge_food_emp_samples' then
    if tg_op = 'UPDATE' then
      if old.result <> 'pending' and ((to_jsonb(new) - 'capa_id') <> (to_jsonb(old) - 'capa_id') or old.capa_id is not null) then
        raise exception 'A resulted sample can''t be changed.' using errcode = '42501';
      end if;
      if new.site_id <> old.site_id or new.test <> old.test or new.sampled_at <> old.sampled_at then
        raise exception 'A sample''s site, test and time can''t change.' using errcode = '42501';
      end if;
    end if;
    if not exists (select 1 from public.forge_food_emp_sites s where s.id = new.site_id and s.organization_id = new.organization_id and new.test = any (s.tests))
       or (new.capa_id is not null and not exists (select 1 from public.forge_corrective_actions a where a.id = new.capa_id and a.organization_id = new.organization_id)) then
      raise exception 'Samples use one of the site''s tests, in the same company.' using errcode = '23514';
    end if;
    return new;

  elsif tg_table_name = 'forge_food_changes' then
    if not public.forge_food_location_in_org(new.location_id, new.organization_id)
       or (new.plan_id is not null and not exists (select 1 from public.forge_food_plans p where p.id = new.plan_id and p.organization_id = new.organization_id and p.location_id = new.location_id))
       or (new.revision_plan_id is not null and not exists (select 1 from public.forge_food_plans p where p.id = new.revision_plan_id and p.organization_id = new.organization_id)) then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' then
      if old.status in ('verified', 'rejected', 'canceled') and to_jsonb(new) - 'updated_at' <> to_jsonb(old) - 'updated_at' then
        raise exception 'A closed change record can''t be edited.' using errcode = '42501';
      end if;
      if new.change_number <> old.change_number then
        raise exception 'A change''s number can''t change.' using errcode = '42501';
      end if;
      if old.status <> 'draft' and (new.title, new.description, new.reason, new.change_type, new.impact, new.requires_plan_revision, new.plan_id, new.location_id)
           is distinct from (old.title, old.description, old.reason, old.change_type, old.impact, old.requires_plan_revision, old.plan_id, old.location_id) then
        raise exception 'A submitted change can''t be edited. Send it back to draft first.' using errcode = '42501';
      end if;
      if new.status <> old.status and not (
        (old.status = 'draft' and new.status in ('submitted', 'canceled'))
        or (old.status = 'submitted' and new.status in ('approved', 'rejected', 'draft', 'canceled'))
        or (old.status = 'approved' and new.status in ('implemented', 'canceled'))
        or (old.status = 'implemented' and new.status = 'verified')
      ) then
        raise exception 'A % change can''t become %.', old.status, new.status using errcode = '42501';
      end if;
      if new.status = 'implemented' and old.status <> 'implemented' and new.requires_plan_revision
         and not exists (select 1 from public.forge_food_plans p where p.id = new.revision_plan_id and p.status = 'approved') then
        raise exception 'The revised food safety plan must be approved before the change is implemented.' using errcode = '23514';
      end if;
    end if;
    return new;

  elsif tg_table_name = 'forge_food_trace_exercises' then
    if not exists (select 1 from public.forge_food_lots l where l.id = new.start_lot_id and l.organization_id = new.organization_id) then
      raise exception 'Food safety records must stay in one company.' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and old.completed_at is not null then
      raise exception 'A completed trace is a closed record.' using errcode = '42501';
    end if;
    return new;
  end if;

  return new;
end;
$$;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'forge_food_lots', 'forge_food_lot_links', 'forge_food_shipments', 'forge_food_monitoring_logs', 'forge_food_deviations',
    'forge_food_deviation_lots', 'forge_food_verifications', 'forge_food_programs', 'forge_food_program_tasks',
    'forge_food_task_completions', 'forge_food_emp_sites', 'forge_food_emp_samples', 'forge_food_changes', 'forge_food_trace_exercises'
  ] loop
    execute format('drop trigger if exists %I on public.%I', v_table || '_guard', v_table);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_food_guard()', v_table || '_guard', v_table);
  end loop;

  foreach v_table in array array['forge_food_plan_products', 'forge_food_process_steps', 'forge_food_hazards', 'forge_food_controls'] loop
    execute format('drop trigger if exists %I on public.%I', v_table || '_guard', v_table);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_food_plan_content_guard()', v_table || '_guard', v_table);
  end loop;
end;
$$;

drop trigger if exists forge_food_plans_guard on public.forge_food_plans;
create trigger forge_food_plans_guard before insert or update on public.forge_food_plans for each row execute function public.forge_food_plan_guard();

-- Only a draft plan can be deleted (approved plans are retired); deleting a whole company still cascades.
create or replace function public.forge_food_plan_delete_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'draft' and exists (select 1 from public.organizations o where o.id = old.organization_id) then
    raise exception 'Only a draft plan can be deleted. Retire an approved plan instead.' using errcode = '42501';
  end if;
  return old;
end;
$$;

drop trigger if exists forge_food_plans_delete_guard on public.forge_food_plans;
create trigger forge_food_plans_delete_guard before delete on public.forge_food_plans for each row execute function public.forge_food_plan_delete_guard();

-- ---------------------------------------------------------------------------
-- A reading outside the critical limits opens a deviation and holds the lot, in the same transaction.
-- ---------------------------------------------------------------------------

/** A limit or reading as text without trailing zeros (14.6000 -> 14.6, 14.0000 -> 14). */
create or replace function public.forge_food_num(p_value numeric)
returns text
language sql
immutable
set search_path = ''
as $$ select case when p_value is null then null when p_value::text like '%.%' then rtrim(rtrim(p_value::text, '0'), '.') else p_value::text end $$;

create or replace function public.forge_food_log_deviation()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_control record;
  v_deviation uuid;
  v_value text;
begin
  if new.within_limits then
    return new;
  end if;

  select code, name, measure_type, critical_min, critical_max, unit into v_control from public.forge_food_controls where id = new.control_id;

  v_value := case when v_control.measure_type = 'numeric' then public.forge_food_num(new.numeric_value) || coalesce(' ' || v_control.unit, '') else 'fail' end;

  insert into public.forge_food_deviations (
    organization_id, deviation_number, plan_id, control_id, monitoring_log_id, location_id, detected_at, detected_by, description, status, disposition
  ) values (
    new.organization_id,
    public.next_forge_food_number(new.organization_id, 'deviation'),
    new.plan_id, new.control_id, new.id, new.location_id, new.recorded_at, new.recorded_by,
    v_control.code || ' ' || v_control.name || ': reading ' || v_value || ' is outside the critical limit'
      || case when v_control.measure_type = 'numeric' then ' (' || coalesce('min ' || public.forge_food_num(v_control.critical_min), '')
           || case when v_control.critical_min is not null and v_control.critical_max is not null then ', ' else '' end
           || coalesce('max ' || public.forge_food_num(v_control.critical_max), '') || ')' else '' end
      || '.' || coalesce(' Notes: ' || new.notes, ''),
    'open',
    case when new.lot_id is null then 'pending' else 'hold' end
  )
  returning id into v_deviation;

  insert into public.forge_food_activity (organization_id, resource_type, resource_id, activity_type, message, actor_user_id, metadata)
  values (new.organization_id, 'deviation', v_deviation, 'opened_from_monitoring', 'Opened automatically: a monitoring reading was outside the critical limit.', new.recorded_by,
          jsonb_build_object('monitoring_log_id', new.id, 'control_id', new.control_id));

  if new.lot_id is not null then
    insert into public.forge_food_deviation_lots (organization_id, deviation_id, lot_id) values (new.organization_id, v_deviation, new.lot_id);

    update public.forge_food_lots
    set status = 'on_hold',
        status_reason = 'Held by deviation: monitoring reading outside the critical limit for ' || v_control.code || '.',
        status_changed_by = new.recorded_by, status_changed_at = now(), updated_at = now()
    where id = new.lot_id and status in ('pending', 'released');

    if found then
      insert into public.forge_food_activity (organization_id, resource_type, resource_id, activity_type, message, actor_user_id, metadata)
      values (new.organization_id, 'lot', new.lot_id, 'held', 'Put on hold automatically by a critical limit deviation.', new.recorded_by, jsonb_build_object('deviation_id', v_deviation));
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists forge_food_logs_deviation on public.forge_food_monitoring_logs;
create trigger forge_food_logs_deviation after insert on public.forge_food_monitoring_logs for each row execute function public.forge_food_log_deviation();

-- ---------------------------------------------------------------------------
-- Plan approval and revision, atomically
-- ---------------------------------------------------------------------------

/** Approves a plan in review, superseding the previously approved version of the same plan. */
create or replace function public.forge_food_approve_plan(p_organization_id uuid, p_plan_id uuid, p_actor uuid, p_reanalysis_months integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan record;
begin
  select * into v_plan from public.forge_food_plans where id = p_plan_id and organization_id = p_organization_id for update;

  if v_plan.id is null then
    raise exception 'Plan not found.' using errcode = 'P0002';
  end if;
  if v_plan.status <> 'in_review' then
    raise exception 'Only a plan in review can be approved.' using errcode = '42501';
  end if;
  if v_plan.submitted_by = p_actor then
    raise exception 'Someone other than the person who submitted it must approve it.' using errcode = '42501';
  end if;

  update public.forge_food_plans
  set status = 'superseded', updated_by = p_actor, updated_at = now()
  where plan_family_id = v_plan.plan_family_id and organization_id = p_organization_id and status = 'approved';

  update public.forge_food_plans
  set status = 'approved', approved_by = p_actor, approved_at = now(),
      reanalysis_due_on = (now()::date + make_interval(months => greatest(1, least(36, coalesce(p_reanalysis_months, 36)))))::date,
      return_reason = null, updated_by = p_actor, updated_at = now()
  where id = v_plan.id;
end;
$$;

/**
 * Starts a revision of an approved plan for an approved management-of-change record: a new draft version with
 * the same products, steps, hazards and controls (new ids, links remapped). Returns the new plan id.
 */
create or replace function public.forge_food_revise_plan(p_organization_id uuid, p_plan_id uuid, p_change_id uuid, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan record;
  v_change record;
  v_new uuid := gen_random_uuid();
begin
  select * into v_plan from public.forge_food_plans where id = p_plan_id and organization_id = p_organization_id for update;
  select * into v_change from public.forge_food_changes where id = p_change_id and organization_id = p_organization_id for update;

  if v_plan.id is null or v_change.id is null then
    raise exception 'Plan or change not found.' using errcode = 'P0002';
  end if;
  if v_plan.status <> 'approved' then
    raise exception 'Only the approved version of a plan can be revised.' using errcode = '42501';
  end if;
  if v_change.status <> 'approved' or not v_change.requires_plan_revision or v_change.plan_id is distinct from v_plan.id then
    raise exception 'The change must be approved and name this plan for revision.' using errcode = '42501';
  end if;
  if v_change.revision_plan_id is not null then
    raise exception 'A revision has already been started for this change.' using errcode = '23505';
  end if;

  insert into public.forge_food_plans (id, organization_id, location_id, plan_family_id, version, plan_number, title, scope_description, status, pcqi_user_id, change_id, created_by, updated_by)
  values (v_new, v_plan.organization_id, v_plan.location_id, v_plan.plan_family_id, v_plan.version + 1, v_plan.plan_number, v_plan.title, v_plan.scope_description, 'draft', v_plan.pcqi_user_id, v_change.id, p_actor, p_actor);

  insert into public.forge_food_plan_products (organization_id, plan_id, product_id)
  select organization_id, v_new, product_id from public.forge_food_plan_products where plan_id = v_plan.id;

  create temporary table if not exists forge_food_revise_map (old_id uuid primary key, new_id uuid not null) on commit drop;
  truncate pg_temp.forge_food_revise_map;

  insert into pg_temp.forge_food_revise_map (old_id, new_id)
  select id, gen_random_uuid() from public.forge_food_process_steps where plan_id = v_plan.id;

  insert into public.forge_food_process_steps (id, organization_id, plan_id, sequence, name, step_type, description)
  select m.new_id, s.organization_id, v_new, s.sequence, s.name, s.step_type, s.description
  from public.forge_food_process_steps s join pg_temp.forge_food_revise_map m on m.old_id = s.id;

  insert into pg_temp.forge_food_revise_map (old_id, new_id)
  select id, gen_random_uuid() from public.forge_food_hazards where plan_id = v_plan.id;

  insert into public.forge_food_hazards (id, organization_id, plan_id, step_id, hazard_type, description, severity, likelihood, requires_control, justification)
  select hm.new_id, h.organization_id, v_new, sm.new_id, h.hazard_type, h.description, h.severity, h.likelihood, h.requires_control, h.justification
  from public.forge_food_hazards h
  join pg_temp.forge_food_revise_map hm on hm.old_id = h.id
  join pg_temp.forge_food_revise_map sm on sm.old_id = h.step_id;

  insert into public.forge_food_controls (
    organization_id, plan_id, step_id, hazard_id, control_type, code, name, measure_type, parameter, unit, critical_min, critical_max,
    monitoring_procedure, frequency_minutes, corrective_action_procedure, verification_procedure, active
  )
  select c.organization_id, v_new, sm.new_id, hm.new_id, c.control_type, c.code, c.name, c.measure_type, c.parameter, c.unit, c.critical_min, c.critical_max,
    c.monitoring_procedure, c.frequency_minutes, c.corrective_action_procedure, c.verification_procedure, c.active
  from public.forge_food_controls c
  join pg_temp.forge_food_revise_map sm on sm.old_id = c.step_id
  left join pg_temp.forge_food_revise_map hm on hm.old_id = c.hazard_id;

  update public.forge_food_changes set revision_plan_id = v_new, updated_at = now() where id = v_change.id;

  return v_new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'forge_food_settings', 'forge_food_sequences', 'forge_food_products', 'forge_food_suppliers', 'forge_food_plans', 'forge_food_plan_products',
    'forge_food_process_steps', 'forge_food_hazards', 'forge_food_controls', 'forge_food_lots', 'forge_food_lot_links', 'forge_food_shipments',
    'forge_food_trace_exercises', 'forge_food_monitoring_logs', 'forge_food_deviations', 'forge_food_deviation_lots', 'forge_food_verifications',
    'forge_food_programs', 'forge_food_program_tasks', 'forge_food_task_completions', 'forge_food_emp_sites', 'forge_food_emp_samples',
    'forge_food_changes', 'forge_food_activity'
  ] loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('revoke all on public.%I from anon, authenticated', v_table);
    execute format('grant all on public.%I to service_role', v_table);
  end loop;
end;
$$;

revoke all on function public.next_forge_food_number(uuid, text) from public, anon, authenticated;
revoke all on function public.forge_food_approve_plan(uuid, uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.forge_food_revise_plan(uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.forge_food_guard() from public, anon, authenticated;
revoke all on function public.forge_food_plan_guard() from public, anon, authenticated;
revoke all on function public.forge_food_plan_content_guard() from public, anon, authenticated;
revoke all on function public.forge_food_plan_delete_guard() from public, anon, authenticated;
revoke all on function public.forge_food_log_deviation() from public, anon, authenticated;
grant execute on function public.next_forge_food_number(uuid, text) to service_role;
grant execute on function public.forge_food_approve_plan(uuid, uuid, uuid, integer) to service_role;
grant execute on function public.forge_food_revise_plan(uuid, uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Forge AI: read-only search capability
-- ---------------------------------------------------------------------------

insert into public.forge_ai_capabilities
  (capability_key, name, description, category, required_permission_key, capability_type, platform_enabled, sensitive, requires_approval, sort_order)
values
  ('search_food_safety', 'Search Food Safety', 'Search food safety plans, controls due for monitoring, open deviations, lots on hold and environmental monitoring positives within the current user permission scope.', 'Safety', 'food_safety.view', 'read', true, false, false, 78)
on conflict (capability_key) do update
set name = excluded.name, description = excluded.description, category = excluded.category, required_permission_key = excluded.required_permission_key,
    capability_type = excluded.capability_type, platform_enabled = true, sensitive = false, requires_approval = false, sort_order = excluded.sort_order, updated_at = now();

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('food_safety.view', 'food_safety', 'View Food Safety', 'See food safety plans, monitoring records, deviations, lots and traces, programs, suppliers and changes. Location scope sees its own facilities.', 'Food Safety', 'view', true, true, 'organization', false, false, true, 'normal', 10),
  ('food_safety.record', 'food_safety', 'Record Food Safety Checks', 'Record CCP and preventive control monitoring, sanitation and program task completions, and environmental swabs.', 'Food Safety', 'record', true, true, 'organization', false, false, true, 'normal', 20),
  ('food_safety.manage', 'food_safety', 'Manage Food Safety', 'Write food safety plans, record deviations and their corrective actions, manage lots, holds, shipments and traces, programs, products, suppliers and change requests.', 'Food Safety', 'manage', true, true, 'organization', false, false, true, 'normal', 30),
  ('food_safety.verify', 'food_safety', 'Verify Food Safety Records', 'Review monitoring and corrective action records, close deviations, record verification activities, and verify completed program tasks and changes. Never their own records.', 'Food Safety', 'verify', true, true, 'organization', false, false, true, 'normal', 40),
  ('food_safety.approve', 'food_safety', 'Approve Food Safety Plans and Changes', 'Approve food safety plans and management-of-change requests, approve suppliers, and release held lots. Never their own submissions.', 'Food Safety', 'approve', true, true, 'organization', true, true, true, 'sensitive', 50),
  ('food_safety.settings', 'food_safety', 'Food Safety Settings', 'Set records review, monitoring grace, warning, mock recall and review intervals.', 'Food Safety', 'settings', true, false, 'organization', false, false, true, 'normal', 60)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    requires_confirmation = excluded.requires_confirmation, is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level,
    sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('read-only', 'food_safety.view', 'organization'),
  ('employee', 'food_safety.view', 'location'),
  ('employee', 'food_safety.record', 'location'),
  ('supervisor', 'food_safety.view', 'location'),
  ('supervisor', 'food_safety.record', 'location'),
  ('supervisor', 'food_safety.manage', 'location'),
  ('safety-manager', 'food_safety.view', 'organization'),
  ('safety-manager', 'food_safety.record', 'organization'),
  ('safety-manager', 'food_safety.manage', 'organization'),
  ('safety-manager', 'food_safety.verify', 'organization'),
  ('safety-manager', 'food_safety.approve', 'organization'),
  ('safety-manager', 'food_safety.settings', 'organization'),
  ('company-admin', 'food_safety.view', 'organization'),
  ('company-admin', 'food_safety.record', 'organization'),
  ('company-admin', 'food_safety.manage', 'organization'),
  ('company-admin', 'food_safety.verify', 'organization'),
  ('company-admin', 'food_safety.approve', 'organization'),
  ('company-admin', 'food_safety.settings', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'food_safety.view', 'organization'),
  ('employee', 'food_safety.view', 'location'),
  ('employee', 'food_safety.record', 'location'),
  ('supervisor', 'food_safety.view', 'location'),
  ('supervisor', 'food_safety.record', 'location'),
  ('supervisor', 'food_safety.manage', 'location'),
  ('location-administrator', 'food_safety.view', 'location'),
  ('location-administrator', 'food_safety.record', 'location'),
  ('location-administrator', 'food_safety.manage', 'location'),
  ('location-administrator', 'food_safety.verify', 'location'),
  ('company-administrator', 'food_safety.view', 'organization'),
  ('company-administrator', 'food_safety.record', 'organization'),
  ('company-administrator', 'food_safety.manage', 'organization'),
  ('company-administrator', 'food_safety.verify', 'organization'),
  ('company-administrator', 'food_safety.approve', 'organization'),
  ('company-administrator', 'food_safety.settings', 'organization'),
  ('company-owner', 'food_safety.view', 'organization'),
  ('company-owner', 'food_safety.record', 'organization'),
  ('company-owner', 'food_safety.manage', 'organization'),
  ('company-owner', 'food_safety.verify', 'organization'),
  ('company-owner', 'food_safety.approve', 'organization'),
  ('company-owner', 'food_safety.settings', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
