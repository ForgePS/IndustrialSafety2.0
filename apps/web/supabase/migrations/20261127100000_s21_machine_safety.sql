-- Port slice 21: Machine Safety.
--
-- Industrial 1.0's Machine Safety module (industrial_machine_safety_records) was a table of titled rows with a free-text
-- status, grouped in the high-risk workspace under "machines". There was no machine register, no safeguards, no guarding
-- assessment, no inspections and no link to LOTO or corrective actions. This slice is built from the parity matrix
-- ("Machine registry, guarding assessments, safeguards, inspections, defects, CAPA and LOTO linkage") and the standards:
--   OSHA 1910.212           general machine guarding: point of operation, nip points, rotating and reciprocating parts,
--                           flying chips and sparks; guards secured and not themselves a hazard
--   OSHA 1910.213 / .215 / .217 / .219
--                           woodworking machinery and saws, abrasive wheels (work rest 1/8 in, tongue guard 1/4 in, ring
--                           test), mechanical power presses (weekly inspection of clutch, brake and single stroke; safety
--                           distance Ds = 63 in/s x Ts for presence-sensing and two-hand devices), power transmission
--   OSHA 1910.147(c)(4)     machines with hazardous energy need a written energy control (LOTO) procedure
--   ANSI B11.0 / B11.19     risk assessment by task and hazard (severity x probability -> high / medium / low / negligible),
--                           safeguard selection, and residual risk after the safeguards
--
-- A machine is an asset (forge_assets, type 'machine') with a machine profile, like forklifts (slice 19) and cranes (slice
-- 20). Safeguards are listed per machine; every inspection checks each one. A critical defect takes the machine out of
-- service, and it stays out until every open critical defect is closed. A defect or an assessed hazard can open a
-- Corrective Action (the app creates it; the row keeps its id). LOTO procedures are the asset's forge_loto_procedures.
--
-- Inspections, defects, assessments and their histories change only inside the functions below (they set
-- forge.machine_workflow).

-- ---------------------------------------------------------------------------
-- Feature, menu, asset type
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('machine_safety', 'Machine Safety', 'Machine register, safeguards, guarding risk assessments, pre-use and periodic inspections, defects and out of service, LOTO and corrective action links.', 'Operations', 'module', 'enabled', true, true, true, true, false, 187)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'machine_safety'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.machines', f.id, 'menu', 'Machine Safety', 'Machine Safety', 'Machines, safeguards, guarding assessments, inspections and defects.', '/machines', 'machines', 'Equipment & Operations', 187, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "machines.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'machine_safety'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

insert into public.forge_lookup_options (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, 'machine', 'Machine', 'Production machinery: presses, saws, grinders, lathes, mills, robots, conveyors and the like.', 17, true, true
from public.forge_lookup_definitions d
where d.lookup_key = 'assets.type'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;

alter table public.forge_asset_status_history drop constraint if exists forge_asset_status_history_source_check;
alter table public.forge_asset_status_history add constraint forge_asset_status_history_source_check
  check (source in ('record_edit','qr_scan','qr_issue','qr_inspection','inspection','import','forklift_check','forklift_defect','crane_inspection','crane_defect',
                    'machine_inspection','machine_defect'));

-- ---------------------------------------------------------------------------
-- Settings and helpers
-- ---------------------------------------------------------------------------

create table if not exists public.forge_machine_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  -- Periodic (documented) inspection interval; a machine may set a shorter one. Power presses: at most 7 days (1910.217(e)(1)(ii)).
  periodic_inspection_days integer not null default 30 check (periodic_inspection_days between 1 and 365),
  -- How long a completed guarding risk assessment stays current (ANSI B11.0: review on change, and periodically).
  assessment_review_months integer not null default 36 check (assessment_review_months between 6 and 60),
  -- A machine with hazardous energy sources needs an approved LOTO procedure (1910.147(c)(4)).
  require_loto_procedure boolean not null default true,
  -- A critical defect takes the machine out of service.
  critical_defect_out_of_service boolean not null default true,
  -- A completed assessment may leave medium residual risk only when each such hazard has a corrective action.
  medium_residual_needs_action boolean not null default true,
  -- Reminder window for inspections and assessments coming due.
  expiry_notice_days integer not null default 14 check (expiry_notice_days between 1 and 90),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create or replace function public.forge_machine_settings_for(p_organization_id uuid)
returns public.forge_machine_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.forge_machine_settings;
begin
  select * into v from public.forge_machine_settings where organization_id = p_organization_id;
  if not found then
    v.organization_id := p_organization_id;
    v.periodic_inspection_days := 30;
    v.assessment_review_months := 36;
    v.require_loto_procedure := true;
    v.critical_defect_out_of_service := true;
    v.medium_residual_needs_action := true;
    v.expiry_notice_days := 14;
  end if;
  return v;
end;
$$;

-- The company's own calendar day (organizations.timezone).
create or replace function public.forge_machine_today(p_organization_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (now() at time zone coalesce((select nullif(timezone, '') from public.organizations where id = p_organization_id), 'America/Chicago'))::date;
$$;

-- Machine types. Group drives which built-in checklist items apply.
create or replace function public.forge_machine_type_label(p_type text)
returns text
language sql
immutable
as $$
  select case p_type
    when 'mechanical_power_press' then 'Mechanical power press'
    when 'hydraulic_press' then 'Hydraulic press'
    when 'press_brake' then 'Press brake'
    when 'shear' then 'Shear'
    when 'table_saw' then 'Table saw'
    when 'band_saw' then 'Band saw'
    when 'radial_arm_saw' then 'Radial arm saw'
    when 'miter_saw' then 'Miter / chop saw'
    when 'abrasive_grinder' then 'Abrasive wheel grinder'
    when 'lathe' then 'Lathe'
    when 'milling_machine' then 'Milling machine'
    when 'drill_press' then 'Drill press'
    when 'cnc_machining_center' then 'CNC machining center'
    when 'injection_molding' then 'Injection molding machine'
    when 'robot_cell' then 'Industrial robot cell'
    when 'conveyor' then 'Conveyor'
    when 'packaging' then 'Packaging machine'
    when 'mixer' then 'Mixer / blender'
    when 'woodworking_other' then 'Other woodworking machine'
    else 'Other machine'
  end;
$$;

create or replace function public.forge_machine_group(p_type text)
returns text
language sql
immutable
as $$
  select case
    when p_type in ('mechanical_power_press','hydraulic_press','press_brake','shear') then 'press'
    when p_type in ('table_saw','band_saw','radial_arm_saw','miter_saw','woodworking_other') then 'saw'
    when p_type = 'abrasive_grinder' then 'grinder'
    when p_type in ('lathe','milling_machine','drill_press','cnc_machining_center') then 'machining'
    when p_type in ('robot_cell','conveyor','packaging','injection_molding','mixer') then 'automated'
    else 'other'
  end;
$$;

-- ANSI B11.0 risk estimation: severity (1 minor .. 4 catastrophic) x probability (1 remote .. 4 very likely).
create or replace function public.forge_machine_risk_level(p_severity integer, p_probability integer)
returns text
language sql
immutable
as $$
  select case
    when p_severity is null or p_probability is null then null
    when p_probability = 4 then case when p_severity >= 2 then 'high' else 'medium' end
    when p_probability = 3 then case when p_severity >= 3 then 'high' when p_severity = 2 then 'medium' else 'low' end
    when p_probability = 2 then case when p_severity >= 3 then 'medium' when p_severity = 2 then 'low' else 'negligible' end
    else case when p_severity >= 3 then 'low' else 'negligible' end
  end;
$$;

-- ---------------------------------------------------------------------------
-- Machines
-- ---------------------------------------------------------------------------

create table if not exists public.forge_machines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  asset_id uuid not null unique references public.forge_assets(id) on delete cascade,
  machine_type text not null check (machine_type in (
    'mechanical_power_press','hydraulic_press','press_brake','shear','table_saw','band_saw','radial_arm_saw','miter_saw',
    'abrasive_grinder','lathe','milling_machine','drill_press','cnc_machining_center','injection_molding','robot_cell',
    'conveyor','packaging','mixer','woodworking_other','other'
  )),
  -- Hazardous energy the machine has (drives the LOTO requirement).
  energy_sources text[] not null default '{}' check (energy_sources <@ array['electrical','pneumatic','hydraulic','mechanical','gravity','thermal','chemical','stored_spring']::text[]),
  -- Mechanical hazards present (1910.212(a)(1)).
  hazards text[] not null default '{}' check (hazards <@ array['point_of_operation','nip_points','rotating_parts','reciprocating_parts','shearing','cutting','crushing','entanglement','flying_debris','ejection','hot_surfaces','noise']::text[]),
  -- Shorter than the company interval when the manufacturer or the machine type calls for it.
  inspection_interval_days integer check (inspection_interval_days between 1 and 365),
  -- Kept by the workflow.
  last_periodic_on date,
  assessment_due_on date,
  operating_instructions text check (char_length(operating_instructions) <= 4000),
  notes text check (char_length(notes) <= 4000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_machines_org_idx on public.forge_machines (organization_id, machine_type);

-- The interval that applies to a machine: its own, the company's, and never more than 7 days for a mechanical power press.
create or replace function public.forge_machine_interval_days(p_organization_id uuid, p_machine_type text, p_own integer)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select case when p_machine_type = 'mechanical_power_press' then least(coalesce(p_own, s.periodic_inspection_days), 7) else coalesce(p_own, s.periodic_inspection_days) end
  from (select (public.forge_machine_settings_for(p_organization_id)).periodic_inspection_days) s;
$$;

create table if not exists public.forge_machine_safeguards (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  machine_id uuid not null references public.forge_machines(id) on delete cascade,
  safeguard_type text not null check (safeguard_type in (
    'fixed_guard','interlocked_guard','adjustable_guard','self_adjusting_guard','light_curtain','laser_scanner','safety_mat',
    'two_hand_control','emergency_stop','pullback','restraint','safety_gate','awareness_barrier','enabling_device','other'
  )),
  -- What it protects, where: "Point of operation, front of die", "Chain drive, left side".
  description text not null check (char_length(description) between 1 and 300),
  hazard text check (hazard in ('point_of_operation','nip_points','rotating_parts','reciprocating_parts','shearing','cutting','crushing','entanglement','flying_debris','ejection','hot_surfaces','noise')),
  -- ISO 13849-1 performance level of the safety function, when known.
  performance_level text check (performance_level in ('a','b','c','d','e')),
  -- Presence-sensing devices and two-hand controls: the machine's measured stopping time and the device's mounting distance.
  stopping_time_ms numeric(7,1) check (stopping_time_ms > 0 and stopping_time_ms <= 10000),
  safety_distance_in numeric(6,1) check (safety_distance_in >= 0 and safety_distance_in <= 500),
  verified_on date,
  notes text check (char_length(notes) <= 2000),
  sort_order integer not null default 0,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_machine_safeguards_machine_idx on public.forge_machine_safeguards (machine_id) where archived_at is null;

-- OSHA 1910.217(c)(3)(iii)(e) / (c)(3)(vii)(c): minimum safety distance Ds = 63 in/s x Ts. Null when it doesn't apply.
create or replace function public.forge_machine_min_safety_distance(p_safeguard_type text, p_stopping_time_ms numeric)
returns numeric
language sql
immutable
as $$
  select case
    when p_safeguard_type in ('light_curtain','laser_scanner','safety_mat','two_hand_control') and p_stopping_time_ms is not null
      then round(63 * p_stopping_time_ms / 1000, 1)
  end;
$$;

-- ---------------------------------------------------------------------------
-- Checklist and inspections
-- ---------------------------------------------------------------------------

create table if not exists public.forge_machine_inspection_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  item_key text unique,
  kind text not null check (kind in ('pre_use','periodic')),
  label text not null check (char_length(label) between 1 and 300),
  -- null = every machine; otherwise the groups it applies to.
  machine_groups text[] check (machine_groups <@ array['press','saw','grinder','machining','automated','other']::text[]),
  critical boolean not null default false,
  allow_na boolean not null default false,
  sort_order integer not null default 100,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.forge_machine_inspections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  machine_id uuid not null references public.forge_machines(id) on delete cascade,
  asset_id uuid not null references public.forge_assets(id) on delete cascade,
  location_id uuid references public.locations(id) on delete set null,
  kind text not null check (kind in ('pre_use','periodic')),
  inspected_on date not null,
  inspector_personnel_id uuid references public.forge_personnel(id) on delete set null,
  inspector_name text not null,
  performed_by_user_id uuid references auth.users(id) on delete set null,
  performed_at timestamptz not null default clock_timestamp(),
  result text not null check (result in ('pass','fail')),
  -- [{item_id | safeguard_id, label, critical, answer, note}]
  answers jsonb not null default '[]'::jsonb,
  notes text,
  took_out_of_service boolean not null default false,
  source text not null default 'app' check (source in ('app','qr_scan')),
  qr_code_id uuid references public.forge_qr_codes(id) on delete set null
);

create index if not exists forge_machine_inspections_machine_idx on public.forge_machine_inspections (machine_id, kind, performed_at desc);

create table if not exists public.forge_machine_defects (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  machine_id uuid not null references public.forge_machines(id) on delete cascade,
  inspection_id uuid references public.forge_machine_inspections(id) on delete set null,
  inspection_item_id uuid references public.forge_machine_inspection_items(id) on delete set null,
  safeguard_id uuid references public.forge_machine_safeguards(id) on delete set null,
  item_label text not null check (char_length(item_label) between 1 and 300),
  description text not null check (char_length(description) between 1 and 4000),
  critical boolean not null default true,
  status text not null default 'open' check (status in ('open','repaired','not_a_defect')),
  capa_id uuid references public.forge_corrective_actions(id) on delete set null,
  reported_by_user_id uuid references auth.users(id) on delete set null,
  reported_by_personnel_id uuid references public.forge_personnel(id) on delete set null,
  reported_by_name text,
  reported_at timestamptz not null default clock_timestamp(),
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  resolution_note text,
  maintenance_id uuid references public.forge_asset_maintenance(id) on delete set null,
  check ((status = 'open') = (resolved_at is null))
);

create index if not exists forge_machine_defects_open_idx on public.forge_machine_defects (organization_id, machine_id) where status = 'open';
create unique index if not exists forge_machine_defects_capa_idx on public.forge_machine_defects (capa_id) where capa_id is not null;

-- ---------------------------------------------------------------------------
-- Guarding risk assessments (ANSI B11.0)
-- ---------------------------------------------------------------------------

create table if not exists public.forge_machine_assessments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  machine_id uuid not null references public.forge_machines(id) on delete cascade,
  assessment_number text not null,
  status text not null default 'draft' check (status in ('draft','completed','superseded','canceled')),
  assessed_on date,
  assessor_personnel_id uuid references public.forge_personnel(id) on delete set null,
  -- Who else took part (operators, maintenance, engineering).
  team text check (char_length(team) <= 1000),
  scope text check (char_length(scope) <= 4000),
  summary text check (char_length(summary) <= 4000),
  next_review_on date,
  created_by uuid references auth.users(id) on delete set null,
  completed_by uuid references auth.users(id) on delete set null,
  completed_at timestamptz,
  canceled_by uuid references auth.users(id) on delete set null,
  canceled_at timestamptz,
  cancel_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, assessment_number)
);

create index if not exists forge_machine_assessments_machine_idx on public.forge_machine_assessments (machine_id, status, assessed_on desc);

create table if not exists public.forge_machine_assessment_hazards (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  assessment_id uuid not null references public.forge_machine_assessments(id) on delete cascade,
  -- The task or mode: normal operation, setup, changeover, cleaning, jam clearing, maintenance.
  task text not null check (char_length(task) between 1 and 200),
  hazard text not null check (hazard in ('point_of_operation','nip_points','rotating_parts','reciprocating_parts','shearing','cutting','crushing','entanglement','flying_debris','ejection','hot_surfaces','noise','electrical','other')),
  description text check (char_length(description) <= 1000),
  severity integer not null check (severity between 1 and 4),
  probability integer not null check (probability between 1 and 4),
  initial_risk text not null check (initial_risk in ('high','medium','low','negligible')),
  -- Existing or planned safeguards (ids on this machine) and other controls (training, signs, procedures).
  safeguard_ids uuid[] not null default '{}',
  controls text check (char_length(controls) <= 2000),
  residual_severity integer check (residual_severity between 1 and 4),
  residual_probability integer check (residual_probability between 1 and 4),
  residual_risk text check (residual_risk in ('high','medium','low','negligible')),
  recommended_action text check (char_length(recommended_action) <= 2000),
  capa_id uuid references public.forge_corrective_actions(id) on delete set null,
  sort_order integer not null default 0
);

create index if not exists forge_machine_assessment_hazards_idx on public.forge_machine_assessment_hazards (assessment_id, sort_order);
create unique index if not exists forge_machine_assessment_hazards_capa_idx on public.forge_machine_assessment_hazards (capa_id) where capa_id is not null;

-- ---------------------------------------------------------------------------
-- Activity and notice log
-- ---------------------------------------------------------------------------

create table if not exists public.forge_machine_activity (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  machine_id uuid references public.forge_machines(id) on delete cascade,
  assessment_id uuid references public.forge_machine_assessments(id) on delete cascade,
  action text not null,
  message text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_name text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists forge_machine_activity_machine_idx on public.forge_machine_activity (machine_id, created_at desc);
create index if not exists forge_machine_activity_assessment_idx on public.forge_machine_activity (assessment_id, created_at desc);

create table if not exists public.forge_machine_notice_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  subject_kind text not null check (subject_kind in ('machine_inspection','machine_assessment','machine_loto')),
  subject_id uuid not null,
  due_on date,
  stage text not null check (stage in ('expiring','expired','missing')),
  recipient_user_id uuid references auth.users(id) on delete cascade,
  sent_at timestamptz not null default now(),
  -- A "missing" notice has no due date; nulls must still count as equal for the once-only rule.
  unique nulls not distinct (subject_kind, subject_id, due_on, stage, recipient_user_id)
);

create or replace function public.forge_machine_log(
  p_organization_id uuid, p_machine_id uuid, p_assessment_id uuid, p_action text, p_message text, p_actor_user_id uuid,
  p_actor_name text default null, p_metadata jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_machine_activity (organization_id, machine_id, assessment_id, action, message, actor_user_id, actor_name, metadata)
  values (p_organization_id, p_machine_id, p_assessment_id, p_action, p_message, p_actor_user_id, p_actor_name, coalesce(p_metadata, '{}'::jsonb));
$$;

-- ---------------------------------------------------------------------------
-- Standing: what's wrong with a machine right now (mirrors forgeMachineRules.machineStanding)
-- ---------------------------------------------------------------------------

create or replace function public.forge_machine_standing(p_organization_id uuid, p_machine_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_settings public.forge_machine_settings := public.forge_machine_settings_for(p_organization_id);
  v_machine public.forge_machines;
  v_asset public.forge_assets;
  v_today date := public.forge_machine_today(p_organization_id);
  v_interval integer;
  v_due date;
  v_problems text[] := '{}';
  v_loto integer;
  v_open integer;
  v_critical integer;
  v_short record;
begin
  select * into v_machine from public.forge_machines where id = p_machine_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Machine not found.' using errcode = 'P0002';
  end if;
  select * into v_asset from public.forge_assets where id = v_machine.asset_id;
  v_interval := public.forge_machine_interval_days(p_organization_id, v_machine.machine_type, v_machine.inspection_interval_days);
  v_due := v_machine.last_periodic_on + v_interval;

  if v_asset.status = 'out_of_service' then
    v_problems := array_append(v_problems, 'Out of service.'::text);
  end if;
  select count(*), count(*) filter (where critical) into v_open, v_critical from public.forge_machine_defects where machine_id = v_machine.id and status = 'open';
  if v_critical > 0 then
    v_problems := array_append(v_problems, (v_critical || ' open critical defect' || case when v_critical = 1 then '' else 's' end || '.')::text);
  end if;
  if v_machine.last_periodic_on is null then
    v_problems := array_append(v_problems, 'No periodic inspection on record.'::text);
  elsif v_due < v_today then
    v_problems := array_append(v_problems, ('Periodic inspection overdue (due ' || to_char(v_due, 'FMMonth FMDD, YYYY') || ').')::text);
  end if;
  if v_machine.assessment_due_on is null then
    v_problems := array_append(v_problems, 'No guarding risk assessment.'::text);
  elsif v_machine.assessment_due_on < v_today then
    v_problems := array_append(v_problems, ('Guarding risk assessment due for review (since ' || to_char(v_machine.assessment_due_on, 'FMMonth FMDD, YYYY') || ').')::text);
  end if;
  select count(*) into v_loto from public.forge_loto_procedures where asset_id = v_machine.asset_id and status = 'approved';
  if v_settings.require_loto_procedure and cardinality(v_machine.energy_sources) > 0 and v_loto = 0 then
    v_problems := array_append(v_problems, 'No approved LOTO procedure for its hazardous energy.'::text);
  end if;
  if not exists (select 1 from public.forge_machine_safeguards where machine_id = v_machine.id and archived_at is null) and cardinality(v_machine.hazards) > 0 then
    v_problems := array_append(v_problems, 'No safeguards listed for its hazards.'::text);
  end if;
  for v_short in
    select description, safety_distance_in, public.forge_machine_min_safety_distance(safeguard_type, stopping_time_ms) as needed
    from public.forge_machine_safeguards
    where machine_id = v_machine.id and archived_at is null
  loop
    if v_short.needed is not null and v_short.safety_distance_in is not null and v_short.safety_distance_in < v_short.needed then
      v_problems := array_append(v_problems, (v_short.description || ': mounted ' || trim_scale(v_short.safety_distance_in) || ' in from the hazard; it must be at least ' || trim_scale(v_short.needed) || ' in (63 in/s x stopping time).')::text);
    end if;
  end loop;

  return jsonb_build_object(
    'problems', to_jsonb(v_problems),
    'interval_days', v_interval,
    'periodic_due_on', v_due,
    'assessment_due_on', v_machine.assessment_due_on,
    'approved_loto', v_loto,
    'open_defects', v_open,
    'open_critical_defects', v_critical
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Workflow functions
-- ---------------------------------------------------------------------------

-- Add a machine: a new asset, or a profile on existing equipment (not a forklift or crane).
create or replace function public.forge_machine_create(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_asset_id uuid := nullif(p_data->>'asset_id', '')::uuid;
  v_asset public.forge_assets;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_name text := nullif(btrim(coalesce(p_data->>'name', '')), '');
  v_id uuid;
begin
  perform set_config('forge.machine_workflow', 'on', true);

  if v_asset_id is not null then
    select * into v_asset from public.forge_assets where id = v_asset_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'That equipment record was not found.' using errcode = 'P0002';
    end if;
    if v_asset.retired_at is not null or v_asset.status = 'retired' then
      raise exception 'Retired equipment can''t be made a machine.' using errcode = '22023';
    end if;
    if exists (select 1 from public.forge_machines where asset_id = v_asset_id) then
      raise exception 'That equipment is already a machine.' using errcode = '23505';
    end if;
    if exists (select 1 from public.forge_forklifts where asset_id = v_asset_id) then
      raise exception 'That equipment is a forklift.' using errcode = '22023';
    end if;
    if exists (select 1 from public.forge_cranes where asset_id = v_asset_id) then
      raise exception 'That equipment is a crane.' using errcode = '22023';
    end if;
    update public.forge_assets set asset_type = 'machine', updated_at = now(), updated_by = p_actor_user_id where id = v_asset_id;
  else
    if v_name is null then
      raise exception 'Give the machine a name or number.' using errcode = '22023';
    end if;
    if v_location is null or not exists (select 1 from public.locations where id = v_location and organization_id = p_organization_id) then
      raise exception 'Choose the machine''s location.' using errcode = '22023';
    end if;
    insert into public.forge_assets (
      organization_id, asset_number, asset_type, name, description, status, condition, criticality,
      manufacturer, model, serial_number, location_id, in_service_date, created_by, updated_by
    )
    values (
      p_organization_id, public.next_forge_asset_number(p_organization_id), 'machine', v_name, nullif(p_data->>'description', ''),
      'active', 'good', 'high',
      nullif(p_data->>'manufacturer', ''), nullif(p_data->>'model', ''), nullif(p_data->>'serial_number', ''),
      v_location, nullif(p_data->>'in_service_date', '')::date, p_actor_user_id, p_actor_user_id
    )
    returning id into v_asset_id;
  end if;

  insert into public.forge_machines (
    organization_id, asset_id, machine_type, energy_sources, hazards, inspection_interval_days, operating_instructions, notes, created_by, updated_by
  )
  values (
    p_organization_id, v_asset_id, p_data->>'machine_type',
    coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'energy_sources', '[]'::jsonb))), '{}'),
    coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'hazards', '[]'::jsonb))), '{}'),
    nullif(p_data->>'inspection_interval_days', '')::integer,
    nullif(btrim(coalesce(p_data->>'operating_instructions', '')), ''), nullif(btrim(coalesce(p_data->>'notes', '')), ''),
    p_actor_user_id, p_actor_user_id
  )
  returning id into v_id;

  insert into public.forge_asset_activity (organization_id, asset_id, activity_type, message, actor_user_id)
  values (p_organization_id, v_asset_id, 'machine_profile', 'Set up as a machine', p_actor_user_id);
  perform public.forge_machine_log(p_organization_id, v_id, null, 'created', 'Machine added', p_actor_user_id);

  return v_id;
end;
$$;

-- Record a pre-use or periodic inspection.
--   p_answers: [{item_id, answer: ok|defect|na, note}] for every checklist item of that kind that applies to the machine's group;
--   p_safeguard_answers: [{safeguard_id, answer: ok|defect, note}] for every current safeguard on the machine.
-- Each defect opens a defect row; a critical item or any failed safeguard takes the machine out of service when the
-- settings say so. A periodic inspection moves the machine's periodic date. Returns {inspection_id, result, out_of_service, defects}.
create or replace function public.forge_machine_record_inspection(
  p_organization_id uuid,
  p_machine_id uuid,
  p_kind text,
  p_actor_user_id uuid,
  p_inspector_personnel_id uuid,
  p_inspector_name text,
  p_inspected_on date,
  p_answers jsonb,
  p_safeguard_answers jsonb,
  p_notes text default null,
  p_source text default 'app',
  p_qr_code_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_machine public.forge_machines;
  v_asset public.forge_assets;
  v_settings public.forge_machine_settings := public.forge_machine_settings_for(p_organization_id);
  v_group text;
  v_today date := public.forge_machine_today(p_organization_id);
  v_on date := coalesce(p_inspected_on, public.forge_machine_today(p_organization_id));
  v_inspector text := nullif(btrim(coalesce(p_inspector_name, '')), '');
  v_item record;
  v_guard record;
  v_answer jsonb;
  v_value text;
  v_note text;
  v_count integer;
  v_snapshot jsonb := '[]'::jsonb;
  v_defects jsonb := '[]'::jsonb;
  v_critical_labels text[] := '{}';
  v_id uuid;
  v_result text := 'pass';
  v_oos boolean := false;
begin
  perform set_config('forge.machine_workflow', 'on', true);

  if p_kind not in ('pre_use','periodic') then
    raise exception 'Choose a pre-use or periodic inspection.' using errcode = '22023';
  end if;
  select * into v_machine from public.forge_machines where id = p_machine_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Machine not found.' using errcode = 'P0002';
  end if;
  v_group := public.forge_machine_group(v_machine.machine_type);
  select * into v_asset from public.forge_assets where id = v_machine.asset_id for update;
  if v_asset.retired_at is not null or v_asset.status = 'retired' then
    raise exception 'This machine is retired.' using errcode = '22023';
  end if;
  if p_kind = 'pre_use' and v_asset.status = 'out_of_service' then
    raise exception 'This machine is out of service. Do not use it until it is returned to service.' using errcode = '22023';
  end if;

  if p_kind = 'pre_use' then
    if p_inspector_personnel_id is null then
      raise exception 'Name the person doing the inspection.' using errcode = '22023';
    end if;
    v_on := v_today;
  end if;
  if p_inspector_personnel_id is not null then
    select btrim(first_name || ' ' || last_name) into v_inspector
    from public.forge_personnel where id = p_inspector_personnel_id and organization_id = p_organization_id and archived_at is null;
    if v_inspector is null then
      raise exception 'That inspector is not in this company.' using errcode = '22023';
    end if;
  end if;
  if v_inspector is null then
    raise exception 'Name the inspector.' using errcode = '22023';
  end if;
  if v_on > v_today then
    raise exception 'The inspection date can''t be in the future.' using errcode = '22023';
  end if;
  if p_kind = 'periodic' and v_on < v_today - 30 then
    raise exception 'Periodic inspections can be entered up to 30 days after they were done.' using errcode = '22023';
  end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'array' or (p_safeguard_answers is not null and jsonb_typeof(p_safeguard_answers) <> 'array') then
    raise exception 'Answer the checklist.' using errcode = '22023';
  end if;

  for v_item in
    select i.*
    from public.forge_machine_inspection_items i
    where (i.organization_id is null or i.organization_id = p_organization_id)
      and i.archived_at is null
      and i.kind = p_kind
      and (i.machine_groups is null or v_group = any (i.machine_groups))
    order by i.sort_order, i.label
  loop
    select count(*) into v_count from jsonb_array_elements(p_answers) a where a->>'item_id' = v_item.id::text;
    if v_count = 0 then
      raise exception 'Answer every item: "%" is missing.', v_item.label using errcode = '22023';
    end if;
    if v_count > 1 then
      raise exception '"%" is answered more than once.', v_item.label using errcode = '22023';
    end if;
    select a into v_answer from jsonb_array_elements(p_answers) a where a->>'item_id' = v_item.id::text;
    v_value := v_answer->>'answer';
    v_note := nullif(btrim(coalesce(v_answer->>'note', '')), '');
    if v_value is null or v_value not in ('ok','defect','na') then
      raise exception 'Answer "%" OK, defect or N/A.', v_item.label using errcode = '22023';
    end if;
    if v_value = 'na' and not v_item.allow_na then
      raise exception '"%" can''t be marked N/A.', v_item.label using errcode = '22023';
    end if;
    if v_value = 'defect' and v_note is null then
      raise exception 'Describe the defect for "%".', v_item.label using errcode = '22023';
    end if;
    if v_note is not null and char_length(v_note) > 1000 then
      raise exception 'The note for "%" is too long.', v_item.label using errcode = '22023';
    end if;
    v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object('item_id', v_item.id, 'label', v_item.label, 'critical', v_item.critical, 'answer', v_value, 'note', v_note));
    if v_value = 'defect' then
      v_result := 'fail';
      v_defects := v_defects || jsonb_build_array(jsonb_build_object('item_id', v_item.id, 'label', v_item.label, 'critical', v_item.critical, 'note', v_note));
      if v_item.critical then
        v_critical_labels := array_append(v_critical_labels, v_item.label::text);
      end if;
    end if;
  end loop;

  if exists (
    select 1 from jsonb_array_elements(p_answers) a
    where not exists (select 1 from jsonb_array_elements(v_snapshot) s where s->>'item_id' = a->>'item_id')
  ) then
    raise exception 'The checklist changed. Reload the page and answer it again.' using errcode = '22023';
  end if;

  -- Every safeguard is checked; a failed safeguard is always critical (1910.212: the guard must be in place).
  for v_guard in
    select g.* from public.forge_machine_safeguards g where g.machine_id = v_machine.id and g.archived_at is null order by g.sort_order, g.created_at
  loop
    select count(*) into v_count from jsonb_array_elements(coalesce(p_safeguard_answers, '[]'::jsonb)) a where a->>'safeguard_id' = v_guard.id::text;
    if v_count = 0 then
      raise exception 'Check every safeguard: "%" is missing.', v_guard.description using errcode = '22023';
    end if;
    if v_count > 1 then
      raise exception '"%" is checked more than once.', v_guard.description using errcode = '22023';
    end if;
    select a into v_answer from jsonb_array_elements(p_safeguard_answers) a where a->>'safeguard_id' = v_guard.id::text;
    v_value := v_answer->>'answer';
    v_note := nullif(btrim(coalesce(v_answer->>'note', '')), '');
    if v_value is null or v_value not in ('ok','defect') then
      raise exception 'Mark the safeguard "%" OK or defect.', v_guard.description using errcode = '22023';
    end if;
    if v_value = 'defect' and v_note is null then
      raise exception 'Describe what is wrong with the safeguard "%".', v_guard.description using errcode = '22023';
    end if;
    if v_note is not null and char_length(v_note) > 1000 then
      raise exception 'The note for "%" is too long.', v_guard.description using errcode = '22023';
    end if;
    v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object('safeguard_id', v_guard.id, 'label', 'Safeguard: ' || v_guard.description, 'critical', true, 'answer', v_value, 'note', v_note));
    if v_value = 'defect' then
      v_result := 'fail';
      v_defects := v_defects || jsonb_build_array(jsonb_build_object('safeguard_id', v_guard.id, 'label', 'Safeguard: ' || v_guard.description, 'critical', true, 'note', v_note));
      v_critical_labels := array_append(v_critical_labels, ('Safeguard: ' || v_guard.description)::text);
    end if;
  end loop;

  if exists (
    select 1 from jsonb_array_elements(coalesce(p_safeguard_answers, '[]'::jsonb)) a
    where not exists (select 1 from jsonb_array_elements(v_snapshot) s where s->>'safeguard_id' = a->>'safeguard_id')
  ) then
    raise exception 'The safeguards changed. Reload the page and answer it again.' using errcode = '22023';
  end if;

  v_oos := cardinality(v_critical_labels) > 0 and v_settings.critical_defect_out_of_service and v_asset.status <> 'out_of_service';

  insert into public.forge_machine_inspections (
    organization_id, machine_id, asset_id, location_id, kind, inspected_on, inspector_personnel_id, inspector_name, performed_by_user_id,
    result, answers, notes, took_out_of_service, source, qr_code_id
  )
  values (
    p_organization_id, v_machine.id, v_machine.asset_id, v_asset.location_id, p_kind, v_on, p_inspector_personnel_id, left(v_inspector, 200), p_actor_user_id,
    v_result, v_snapshot, nullif(btrim(coalesce(p_notes, '')), ''), v_oos,
    case when p_source = 'qr_scan' then 'qr_scan' else 'app' end, p_qr_code_id
  )
  returning id into v_id;

  insert into public.forge_machine_defects (
    organization_id, machine_id, inspection_id, inspection_item_id, safeguard_id, item_label, description, critical,
    reported_by_user_id, reported_by_personnel_id, reported_by_name
  )
  select p_organization_id, v_machine.id, v_id, nullif(d->>'item_id', '')::uuid, nullif(d->>'safeguard_id', '')::uuid, d->>'label', d->>'note', (d->>'critical')::boolean,
    p_actor_user_id, p_inspector_personnel_id, v_inspector
  from jsonb_array_elements(v_defects) d;

  if p_kind = 'periodic' and (v_machine.last_periodic_on is null or v_on > v_machine.last_periodic_on) then
    update public.forge_machines set last_periodic_on = v_on, updated_at = now() where id = v_machine.id;
  end if;

  if v_oos then
    perform public.forge_set_asset_service_status(
      p_organization_id, v_machine.asset_id, 'out_of_service',
      case when p_kind = 'periodic' then 'Periodic inspection failed: ' else 'Pre-use inspection failed: ' end || array_to_string(v_critical_labels, '; '), null,
      'machine_inspection', p_qr_code_id, p_actor_user_id, p_inspector_personnel_id, v_inspector, 'machine_inspection', v_id
    );
  end if;

  perform public.forge_machine_log(
    p_organization_id, v_machine.id, null, 'inspection',
    case when p_kind = 'periodic' then 'Periodic inspection ' else 'Pre-use inspection ' end ||
    case when v_result = 'pass' then 'passed'
         when v_oos then 'failed; taken out of service'
         when cardinality(v_critical_labels) > 0 then 'failed'
         else 'found ' || jsonb_array_length(v_defects) || ' non-critical defect(s)' end,
    p_actor_user_id, v_inspector, jsonb_build_object('inspection_id', v_id, 'kind', p_kind)
  );

  return jsonb_build_object('inspection_id', v_id, 'result', v_result, 'out_of_service', v_oos, 'defects', jsonb_array_length(v_defects));
end;
$$;

-- Report a defect outside an inspection (an operator notices a missing guard). Critical ones take the machine out of service.
create or replace function public.forge_machine_report_defect(
  p_organization_id uuid, p_machine_id uuid, p_actor_user_id uuid, p_reporter_personnel_id uuid, p_reporter_name text,
  p_label text, p_description text, p_critical boolean, p_safeguard_id uuid default null, p_qr_code_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_machine public.forge_machines;
  v_asset public.forge_assets;
  v_settings public.forge_machine_settings := public.forge_machine_settings_for(p_organization_id);
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_description text := nullif(btrim(coalesce(p_description, '')), '');
  v_reporter text := nullif(btrim(coalesce(p_reporter_name, '')), '');
  v_critical boolean := coalesce(p_critical, true) or p_safeguard_id is not null;
  v_id uuid;
  v_oos boolean := false;
begin
  perform set_config('forge.machine_workflow', 'on', true);

  select * into v_machine from public.forge_machines where id = p_machine_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Machine not found.' using errcode = 'P0002';
  end if;
  select * into v_asset from public.forge_assets where id = v_machine.asset_id for update;
  if v_asset.retired_at is not null or v_asset.status = 'retired' then
    raise exception 'This machine is retired.' using errcode = '22023';
  end if;
  if p_safeguard_id is not null then
    select 'Safeguard: ' || description into v_label from public.forge_machine_safeguards where id = p_safeguard_id and machine_id = v_machine.id and archived_at is null;
    if v_label is null then
      raise exception 'That safeguard is not on this machine.' using errcode = '22023';
    end if;
  end if;
  if v_label is null then
    raise exception 'Say what is wrong (a short title).' using errcode = '22023';
  end if;
  if v_description is null then
    raise exception 'Describe the defect.' using errcode = '22023';
  end if;
  if p_reporter_personnel_id is not null then
    select btrim(first_name || ' ' || last_name) into v_reporter from public.forge_personnel where id = p_reporter_personnel_id and organization_id = p_organization_id;
    if v_reporter is null then
      raise exception 'That person is not in this company.' using errcode = '22023';
    end if;
  end if;

  insert into public.forge_machine_defects (organization_id, machine_id, safeguard_id, item_label, description, critical, reported_by_user_id, reported_by_personnel_id, reported_by_name)
  values (p_organization_id, v_machine.id, p_safeguard_id, left(v_label, 300), left(v_description, 4000), v_critical, p_actor_user_id, p_reporter_personnel_id, v_reporter)
  returning id into v_id;

  if v_critical and v_settings.critical_defect_out_of_service and v_asset.status = 'active' then
    perform public.forge_set_asset_service_status(
      p_organization_id, v_machine.asset_id, 'out_of_service', left('Defect reported: ' || v_label, 500), null,
      'machine_defect', p_qr_code_id, p_actor_user_id, p_reporter_personnel_id, v_reporter, 'machine_defect', v_id
    );
    v_oos := true;
  end if;

  perform public.forge_machine_log(p_organization_id, v_machine.id, null, 'defect', 'Defect reported: ' || v_label || case when v_oos then '; taken out of service' else '' end,
    p_actor_user_id, v_reporter, jsonb_build_object('defect_id', v_id));

  return jsonb_build_object('defect_id', v_id, 'out_of_service', v_oos);
end;
$$;

create or replace function public.forge_machine_resolve_defect(
  p_organization_id uuid, p_defect_id uuid, p_actor_user_id uuid, p_status text, p_note text, p_record_repair boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_defect public.forge_machine_defects;
  v_machine public.forge_machines;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_maintenance uuid;
begin
  perform set_config('forge.machine_workflow', 'on', true);

  select * into v_defect from public.forge_machine_defects where id = p_defect_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Defect not found.' using errcode = 'P0002';
  end if;
  if v_defect.status <> 'open' then
    raise exception 'This defect is already closed.' using errcode = '22023';
  end if;
  if p_status not in ('repaired','not_a_defect') then
    raise exception 'Close the defect as repaired or not a defect.' using errcode = '22023';
  end if;
  if v_note is null then
    raise exception '%', case when p_status = 'repaired' then 'Say what was repaired.' else 'Say why this is not a defect.' end using errcode = '22023';
  end if;
  select * into v_machine from public.forge_machines where id = v_defect.machine_id;

  if p_status = 'repaired' and p_record_repair then
    insert into public.forge_asset_maintenance (organization_id, asset_id, maintenance_type, status, performed_on, description, findings, corrective_action, created_by, updated_by)
    values (p_organization_id, v_machine.asset_id, 'corrective', 'completed', public.forge_machine_today(p_organization_id), 'Machine defect: ' || v_defect.item_label, v_defect.description, v_note, p_actor_user_id, p_actor_user_id)
    returning id into v_maintenance;
  end if;

  update public.forge_machine_defects
  set status = p_status, resolved_by = p_actor_user_id, resolved_at = clock_timestamp(), resolution_note = left(v_note, 4000), maintenance_id = v_maintenance
  where id = v_defect.id;

  perform public.forge_machine_log(p_organization_id, v_defect.machine_id, null, 'defect_closed',
    case when p_status = 'repaired' then 'Defect repaired: ' else 'Not a defect: ' end || v_defect.item_label,
    p_actor_user_id, null, jsonb_build_object('defect_id', v_defect.id));
end;
$$;

-- Link the Corrective Action the app opened for a defect or an assessed hazard (once; it can't be swapped).
create or replace function public.forge_machine_link_capa(p_organization_id uuid, p_actor_user_id uuid, p_subject text, p_subject_id uuid, p_capa_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_machine uuid;
  v_assessment uuid;
  v_label text;
begin
  perform set_config('forge.machine_workflow', 'on', true);

  if not exists (select 1 from public.forge_corrective_actions where id = p_capa_id and organization_id = p_organization_id) then
    raise exception 'That Corrective Action is not in this company.' using errcode = '22023';
  end if;
  if p_subject = 'defect' then
    update public.forge_machine_defects set capa_id = p_capa_id
    where id = p_subject_id and organization_id = p_organization_id and capa_id is null
    returning machine_id, item_label into v_machine, v_label;
  elsif p_subject = 'hazard' then
    update public.forge_machine_assessment_hazards h set capa_id = p_capa_id
    where h.id = p_subject_id and h.organization_id = p_organization_id and h.capa_id is null
    returning h.assessment_id, h.task into v_assessment, v_label;
    select machine_id into v_machine from public.forge_machine_assessments where id = v_assessment;
  else
    raise exception 'Link a defect or a hazard.' using errcode = '22023';
  end if;
  if v_machine is null then
    raise exception 'Not found, or it already has a Corrective Action.' using errcode = '22023';
  end if;
  perform public.forge_machine_log(p_organization_id, v_machine, v_assessment, 'capa', 'Corrective Action opened for ' || v_label, p_actor_user_id, null,
    jsonb_build_object('capa_id', p_capa_id, 'subject', p_subject, 'subject_id', p_subject_id));
end;
$$;

create or replace function public.forge_machine_return_to_service(p_organization_id uuid, p_machine_id uuid, p_actor_user_id uuid, p_notes text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_machine public.forge_machines;
begin
  select * into v_machine from public.forge_machines where id = p_machine_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Machine not found.' using errcode = 'P0002';
  end if;
  if (select status from public.forge_assets where id = v_machine.asset_id) <> 'out_of_service' then
    raise exception 'This machine is not out of service.' using errcode = '22023';
  end if;
  perform public.forge_set_asset_service_status(
    p_organization_id, v_machine.asset_id, 'active', 'Returned to service', nullif(btrim(coalesce(p_notes, '')), ''),
    'machine_defect', null, p_actor_user_id, null, null, null, null
  );
  perform public.forge_machine_log(p_organization_id, v_machine.id, null, 'returned', 'Returned to service', p_actor_user_id);
end;
$$;

create or replace function public.forge_machine_take_out_of_service(p_organization_id uuid, p_machine_id uuid, p_actor_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_machine public.forge_machines;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_reason is null then
    raise exception 'Say why the machine is out of service.' using errcode = '22023';
  end if;
  select * into v_machine from public.forge_machines where id = p_machine_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Machine not found.' using errcode = 'P0002';
  end if;
  if (select status from public.forge_assets where id = v_machine.asset_id) <> 'active' then
    raise exception 'Only a machine in service can be taken out of service.' using errcode = '22023';
  end if;
  perform public.forge_set_asset_service_status(
    p_organization_id, v_machine.asset_id, 'out_of_service', left(v_reason, 500), null,
    'machine_defect', null, p_actor_user_id, null, null, null, null
  );
  perform public.forge_machine_log(p_organization_id, v_machine.id, null, 'out_of_service', 'Taken out of service: ' || v_reason, p_actor_user_id);
end;
$$;

-- Create (p_assessment_id null) or change a draft assessment and replace its hazards:
-- [{task, hazard, description, severity, probability, safeguard_ids, controls, residual_severity, residual_probability, recommended_action}].
-- Hazard rows keep their id (and Corrective Action) when the same id is sent back.
create or replace function public.forge_machine_assessment_save(
  p_organization_id uuid, p_actor_user_id uuid, p_assessment_id uuid, p_machine_id uuid, p_data jsonb, p_hazards jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_assessment public.forge_machine_assessments;
  v_machine public.forge_machines;
  v_id uuid := p_assessment_id;
  v_year text := to_char(public.forge_machine_today(p_organization_id), 'YYYY');
  v_seq integer;
  v_row jsonb;
  v_sort integer := 0;
  v_keep uuid[] := '{}';
  v_hazard_id uuid;
  v_guard uuid;
  v_assessor uuid := nullif(p_data->>'assessor_personnel_id', '')::uuid;
begin
  perform set_config('forge.machine_workflow', 'on', true);

  if v_id is not null then
    select * into v_assessment from public.forge_machine_assessments where id = v_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'Assessment not found.' using errcode = 'P0002';
    end if;
    if v_assessment.status <> 'draft' then
      raise exception 'Only a draft assessment can be changed. Start a new assessment to review it.' using errcode = '22023';
    end if;
    p_machine_id := v_assessment.machine_id;
  end if;
  select * into v_machine from public.forge_machines where id = p_machine_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Machine not found.' using errcode = 'P0002';
  end if;
  if v_assessor is not null and not exists (select 1 from public.forge_personnel where id = v_assessor and organization_id = p_organization_id) then
    raise exception 'The assessor is not in this company.' using errcode = '22023';
  end if;
  if nullif(p_data->>'assessed_on', '')::date > public.forge_machine_today(p_organization_id) then
    raise exception 'The assessment date can''t be in the future.' using errcode = '22023';
  end if;
  if p_hazards is not null and jsonb_typeof(p_hazards) <> 'array' then
    raise exception 'Hazards must be a list.' using errcode = '22023';
  end if;

  if v_id is null then
    if exists (select 1 from public.forge_machine_assessments where machine_id = v_machine.id and status = 'draft') then
      raise exception 'This machine already has a draft assessment. Finish or cancel it first.' using errcode = '23505';
    end if;
    perform pg_advisory_xact_lock(hashtext('forge_machine_assessment_number:' || p_organization_id::text));
    select coalesce(max(nullif(split_part(assessment_number, '-', 3), '')::integer), 0) + 1 into v_seq
    from public.forge_machine_assessments where organization_id = p_organization_id and assessment_number like 'MA-' || v_year || '-%';
    insert into public.forge_machine_assessments (organization_id, machine_id, assessment_number, created_by)
    values (p_organization_id, v_machine.id, 'MA-' || v_year || '-' || lpad(v_seq::text, 4, '0'), p_actor_user_id)
    returning id into v_id;
    perform public.forge_machine_log(p_organization_id, v_machine.id, v_id, 'assessment', 'Guarding risk assessment started', p_actor_user_id);
  end if;

  update public.forge_machine_assessments
  set assessed_on = nullif(p_data->>'assessed_on', '')::date,
      assessor_personnel_id = v_assessor,
      team = nullif(btrim(coalesce(p_data->>'team', '')), ''),
      scope = nullif(btrim(coalesce(p_data->>'scope', '')), ''),
      summary = nullif(btrim(coalesce(p_data->>'summary', '')), ''),
      updated_at = now()
  where id = v_id;

  if p_hazards is not null then
    for v_row in select * from jsonb_array_elements(p_hazards) loop
      v_sort := v_sort + 1;
      if nullif(btrim(coalesce(v_row->>'task', '')), '') is null then
        raise exception 'Hazard %: say which task or mode (normal operation, setup, cleaning, maintenance).', v_sort using errcode = '22023';
      end if;
      if nullif(v_row->>'severity', '') is null or nullif(v_row->>'probability', '') is null then
        raise exception 'Hazard %: rate its severity and probability.', v_sort using errcode = '22023';
      end if;
      foreach v_guard in array coalesce(array(select jsonb_array_elements_text(coalesce(v_row->'safeguard_ids', '[]'::jsonb))::uuid), '{}') loop
        if not exists (select 1 from public.forge_machine_safeguards where id = v_guard and machine_id = v_machine.id) then
          raise exception 'Hazard %: a safeguard is not on this machine.', v_sort using errcode = '22023';
        end if;
      end loop;
      v_hazard_id := nullif(v_row->>'id', '')::uuid;
      if v_hazard_id is not null and not exists (select 1 from public.forge_machine_assessment_hazards where id = v_hazard_id and assessment_id = v_id) then
        v_hazard_id := null;
      end if;
      if v_hazard_id is null then
        insert into public.forge_machine_assessment_hazards (organization_id, assessment_id, task, hazard, severity, probability, initial_risk)
        values (p_organization_id, v_id, 'x', coalesce(nullif(v_row->>'hazard', ''), 'other'), (v_row->>'severity')::integer, (v_row->>'probability')::integer,
          public.forge_machine_risk_level((v_row->>'severity')::integer, (v_row->>'probability')::integer))
        returning id into v_hazard_id;
      end if;
      update public.forge_machine_assessment_hazards
      set task = left(btrim(v_row->>'task'), 200),
          hazard = coalesce(nullif(v_row->>'hazard', ''), 'other'),
          description = nullif(btrim(coalesce(v_row->>'description', '')), ''),
          severity = (v_row->>'severity')::integer,
          probability = (v_row->>'probability')::integer,
          initial_risk = public.forge_machine_risk_level((v_row->>'severity')::integer, (v_row->>'probability')::integer),
          safeguard_ids = coalesce(array(select jsonb_array_elements_text(coalesce(v_row->'safeguard_ids', '[]'::jsonb))::uuid), '{}'),
          controls = nullif(btrim(coalesce(v_row->>'controls', '')), ''),
          residual_severity = nullif(v_row->>'residual_severity', '')::integer,
          residual_probability = nullif(v_row->>'residual_probability', '')::integer,
          residual_risk = public.forge_machine_risk_level(nullif(v_row->>'residual_severity', '')::integer, nullif(v_row->>'residual_probability', '')::integer),
          recommended_action = nullif(btrim(coalesce(v_row->>'recommended_action', '')), ''),
          sort_order = v_sort
      where id = v_hazard_id;
      v_keep := array_append(v_keep, v_hazard_id);
    end loop;
    if exists (select 1 from public.forge_machine_assessment_hazards where assessment_id = v_id and not (id = any (v_keep)) and capa_id is not null) then
      raise exception 'A hazard with a Corrective Action can''t be removed.' using errcode = '22023';
    end if;
    delete from public.forge_machine_assessment_hazards where assessment_id = v_id and not (id = any (v_keep));
  end if;

  return v_id;
end;
$$;

-- What stops a draft assessment being completed (empty when it can be).
create or replace function public.forge_machine_assessment_problems(p_organization_id uuid, p_assessment_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_assessment public.forge_machine_assessments;
  v_machine public.forge_machines;
  v_settings public.forge_machine_settings := public.forge_machine_settings_for(p_organization_id);
  v_problems text[] := '{}';
  v_row record;
  v_hazard text;
begin
  select * into v_assessment from public.forge_machine_assessments where id = p_assessment_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Assessment not found.' using errcode = 'P0002';
  end if;
  select * into v_machine from public.forge_machines where id = v_assessment.machine_id;
  if v_assessment.assessed_on is null then
    v_problems := array_append(v_problems, 'Enter the date of the assessment.'::text);
  end if;
  if v_assessment.assessor_personnel_id is null then
    v_problems := array_append(v_problems, 'Name who led the assessment.'::text);
  end if;
  if not exists (select 1 from public.forge_machine_assessment_hazards where assessment_id = v_assessment.id) then
    v_problems := array_append(v_problems, 'List at least one task and hazard.'::text);
  end if;
  -- Every mechanical hazard the machine is marked with is assessed.
  foreach v_hazard in array v_machine.hazards loop
    if not exists (select 1 from public.forge_machine_assessment_hazards where assessment_id = v_assessment.id and hazard = v_hazard) then
      v_problems := array_append(v_problems, ('The machine is marked with ' || replace(v_hazard, '_', ' ') || ' hazards; assess them.')::text);
    end if;
  end loop;
  for v_row in select * from public.forge_machine_assessment_hazards where assessment_id = v_assessment.id order by sort_order loop
    if v_row.residual_risk is null then
      v_problems := array_append(v_problems, (v_row.task || ': rate the risk that remains with the safeguards in place.')::text);
    elsif v_row.residual_risk = 'high' then
      v_problems := array_append(v_problems, (v_row.task || ': the risk that remains is high. Add safeguards until it is medium or lower.')::text);
    elsif v_row.residual_risk = 'medium' and v_settings.medium_residual_needs_action and v_row.capa_id is null then
      v_problems := array_append(v_problems, (v_row.task || ': the risk that remains is medium. Open a corrective action for it.')::text);
    end if;
    if v_row.residual_risk is not null and v_row.initial_risk in ('high','medium') and cardinality(v_row.safeguard_ids) = 0 and nullif(btrim(coalesce(v_row.controls, '')), '') is null then
      v_problems := array_append(v_problems, (v_row.task || ': name the safeguards or other controls that bring the risk down.')::text);
    end if;
  end loop;
  return v_problems;
end;
$$;

-- complete (checks; supersedes the last completed one; sets the review date) / cancel (with a reason).
create or replace function public.forge_machine_assessment_transition(p_organization_id uuid, p_assessment_id uuid, p_actor_user_id uuid, p_action text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_assessment public.forge_machine_assessments;
  v_settings public.forge_machine_settings := public.forge_machine_settings_for(p_organization_id);
  v_problems text[];
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_review date;
begin
  perform set_config('forge.machine_workflow', 'on', true);

  select * into v_assessment from public.forge_machine_assessments where id = p_assessment_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Assessment not found.' using errcode = 'P0002';
  end if;
  if v_assessment.status <> 'draft' then
    raise exception 'Only a draft assessment can be %.', case when p_action = 'complete' then 'completed' else 'canceled' end using errcode = '22023';
  end if;

  if p_action = 'complete' then
    v_problems := public.forge_machine_assessment_problems(p_organization_id, v_assessment.id);
    if cardinality(v_problems) > 0 then
      raise exception '%', v_problems[1] using errcode = '22023', detail = array_to_string(v_problems, E'\n');
    end if;
    v_review := (v_assessment.assessed_on + make_interval(months => v_settings.assessment_review_months))::date;
    update public.forge_machine_assessments set status = 'superseded', updated_at = now()
    where machine_id = v_assessment.machine_id and status = 'completed';
    update public.forge_machine_assessments
    set status = 'completed', completed_by = p_actor_user_id, completed_at = now(), next_review_on = v_review, updated_at = now()
    where id = v_assessment.id;
    update public.forge_machines set assessment_due_on = v_review, updated_at = now() where id = v_assessment.machine_id;
    perform public.forge_machine_log(p_organization_id, v_assessment.machine_id, v_assessment.id, 'assessment',
      'Guarding risk assessment ' || v_assessment.assessment_number || ' completed; review by ' || to_char(v_review, 'FMMonth FMDD, YYYY'), p_actor_user_id);
  elsif p_action = 'cancel' then
    if v_note is null then
      raise exception 'Say why the assessment is canceled.' using errcode = '22023';
    end if;
    update public.forge_machine_assessments
    set status = 'canceled', canceled_by = p_actor_user_id, canceled_at = now(), cancel_reason = left(v_note, 1000), updated_at = now()
    where id = v_assessment.id;
    perform public.forge_machine_log(p_organization_id, v_assessment.machine_id, v_assessment.id, 'assessment', 'Assessment ' || v_assessment.assessment_number || ' canceled: ' || v_note, p_actor_user_id);
  else
    raise exception 'Unknown action.' using errcode = '22023';
  end if;

  select * into v_assessment from public.forge_machine_assessments where id = p_assessment_id;
  return jsonb_build_object('status', v_assessment.status, 'next_review_on', v_assessment.next_review_on);
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- Workflow-only tables: writes need forge.machine_workflow; deletes only via a cascade (hazards inside the workflow).
create or replace function public.forge_machine_workflow_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_name text := replace(replace(replace(tg_table_name, 'forge_machine_', ''), 'forge_', ''), '_', ' ');
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    if tg_table_name = 'forge_machine_assessment_hazards' and coalesce(current_setting('forge.machine_workflow', true), '') = 'on' then
      return old;
    end if;
    raise exception '% records can''t be deleted.', initcap(v_name) using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 then
    return new;
  end if;
  if coalesce(current_setting('forge.machine_workflow', true), '') <> 'on' then
    raise exception 'Use the machine safety workflow to change %.', v_name using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.organization_id is distinct from old.organization_id then
    raise exception 'A record can''t move to another company.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create or replace function public.forge_machine_append_only_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception '% can''t be deleted.', case when tg_table_name = 'forge_machine_activity' then 'History' else 'Inspections' end using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if pg_trigger_depth() > 1 then
      return new;
    end if;
    raise exception '% can''t be changed.', case when tg_table_name = 'forge_machine_activity' then 'History' else 'Inspections' end using errcode = '42501';
  end if;
  if tg_table_name = 'forge_machine_inspections' and coalesce(current_setting('forge.machine_workflow', true), '') <> 'on' then
    raise exception 'Use the machine safety workflow to record an inspection.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Machine profiles: descriptive fields edited directly; the asset, the periodic date and the assessment date only via the workflow.
create or replace function public.forge_machines_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception 'Retire the machine''s asset instead of deleting the machine.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if coalesce(current_setting('forge.machine_workflow', true), '') <> 'on' then
      raise exception 'Use the machine safety workflow to add a machine.' using errcode = '42501';
    end if;
    return new;
  end if;
  if pg_trigger_depth() > 1 and coalesce(current_setting('forge.machine_workflow', true), '') <> 'on' then
    return new;
  end if;
  if new.asset_id <> old.asset_id or new.organization_id <> old.organization_id then
    raise exception 'A machine profile can''t move to another asset.' using errcode = '42501';
  end if;
  if (new.last_periodic_on is distinct from old.last_periodic_on or new.assessment_due_on is distinct from old.assessment_due_on)
     and coalesce(current_setting('forge.machine_workflow', true), '') <> 'on' then
    raise exception 'Record an inspection or complete an assessment to change its dates.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Safeguards: added and edited directly (by the app), archived instead of deleted, fixed to their machine.
create or replace function public.forge_machine_safeguards_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception 'Archive a safeguard instead of deleting it.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.forge_machines where id = new.machine_id and organization_id = new.organization_id) then
    raise exception 'The machine belongs to another company.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and (new.machine_id <> old.machine_id or new.organization_id <> old.organization_id) then
    raise exception 'A safeguard can''t move to another machine.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.forge_machine_inspection_items_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('forge.machine_seed', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception 'Archive a checklist item instead of deleting it.' using errcode = '42501';
  end if;
  if (tg_op = 'INSERT' and new.organization_id is null) or (tg_op = 'UPDATE' and old.organization_id is null) then
    raise exception 'Built-in checklist items can''t be changed.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.organization_id is distinct from old.organization_id then
    raise exception 'A checklist item can''t move to another company.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Every reference stays inside one company.
create or replace function public.forge_machine_company_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_table_name = 'forge_machine_inspections' then
    if not exists (select 1 from public.forge_machines where id = new.machine_id and organization_id = new.organization_id and asset_id = new.asset_id) then
      raise exception 'The machine belongs to another company.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_machine_defects' then
    if not exists (select 1 from public.forge_machines where id = new.machine_id and organization_id = new.organization_id)
       or (new.safeguard_id is not null and not exists (select 1 from public.forge_machine_safeguards where id = new.safeguard_id and machine_id = new.machine_id))
       or (new.capa_id is not null and not exists (select 1 from public.forge_corrective_actions where id = new.capa_id and organization_id = new.organization_id)) then
      raise exception 'Links stay inside one company.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_machine_assessments' then
    if not exists (select 1 from public.forge_machines where id = new.machine_id and organization_id = new.organization_id)
       or (new.assessor_personnel_id is not null and not exists (select 1 from public.forge_personnel where id = new.assessor_personnel_id and organization_id = new.organization_id)) then
      raise exception 'Links stay inside one company.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_machine_assessment_hazards' then
    if not exists (select 1 from public.forge_machine_assessments where id = new.assessment_id and organization_id = new.organization_id)
       or (new.capa_id is not null and not exists (select 1 from public.forge_corrective_actions where id = new.capa_id and organization_id = new.organization_id)) then
      raise exception 'Links stay inside one company.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

-- A machine with an open critical defect stays out of service, whichever screen or scan tries to return it.
create or replace function public.forge_machine_asset_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_label text;
begin
  if old.status = 'out_of_service' and new.status is distinct from old.status and new.status <> 'retired' then
    select d.item_label into v_label
    from public.forge_machines m
    join public.forge_machine_defects d on d.machine_id = m.id and d.status = 'open' and d.critical
    where m.asset_id = new.id
    order by d.reported_at
    limit 1;
    if v_label is not null then
      raise exception 'This machine has an open critical defect (%). Close it as repaired before returning the machine to service.', v_label using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

-- A machine can't also be set up as a forklift or a crane.
create or replace function public.forge_machine_exclusive_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if exists (select 1 from public.forge_machines where asset_id = new.asset_id) then
    raise exception 'That equipment is a machine.' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_machines_guard on public.forge_machines;
create trigger forge_machines_guard before insert or update or delete on public.forge_machines
for each row execute function public.forge_machines_guard();

drop trigger if exists forge_machine_safeguards_guard on public.forge_machine_safeguards;
create trigger forge_machine_safeguards_guard before insert or update or delete on public.forge_machine_safeguards
for each row execute function public.forge_machine_safeguards_guard();

drop trigger if exists forge_machine_inspection_items_guard on public.forge_machine_inspection_items;
create trigger forge_machine_inspection_items_guard before insert or update or delete on public.forge_machine_inspection_items
for each row execute function public.forge_machine_inspection_items_guard();

drop trigger if exists forge_machine_inspections_guard on public.forge_machine_inspections;
create trigger forge_machine_inspections_guard before insert or update or delete on public.forge_machine_inspections
for each row execute function public.forge_machine_append_only_guard();

drop trigger if exists forge_machine_inspections_company on public.forge_machine_inspections;
create trigger forge_machine_inspections_company before insert on public.forge_machine_inspections
for each row execute function public.forge_machine_company_guard();

drop trigger if exists forge_machine_defects_guard on public.forge_machine_defects;
create trigger forge_machine_defects_guard before insert or update or delete on public.forge_machine_defects
for each row execute function public.forge_machine_workflow_guard();

drop trigger if exists forge_machine_defects_company on public.forge_machine_defects;
create trigger forge_machine_defects_company before insert or update on public.forge_machine_defects
for each row execute function public.forge_machine_company_guard();

drop trigger if exists forge_machine_assessments_guard on public.forge_machine_assessments;
create trigger forge_machine_assessments_guard before insert or update or delete on public.forge_machine_assessments
for each row execute function public.forge_machine_workflow_guard();

drop trigger if exists forge_machine_assessments_company on public.forge_machine_assessments;
create trigger forge_machine_assessments_company before insert or update on public.forge_machine_assessments
for each row execute function public.forge_machine_company_guard();

drop trigger if exists forge_machine_assessment_hazards_guard on public.forge_machine_assessment_hazards;
create trigger forge_machine_assessment_hazards_guard before insert or update or delete on public.forge_machine_assessment_hazards
for each row execute function public.forge_machine_workflow_guard();

drop trigger if exists forge_machine_assessment_hazards_company on public.forge_machine_assessment_hazards;
create trigger forge_machine_assessment_hazards_company before insert or update on public.forge_machine_assessment_hazards
for each row execute function public.forge_machine_company_guard();

drop trigger if exists forge_machine_activity_guard on public.forge_machine_activity;
create trigger forge_machine_activity_guard before update or delete on public.forge_machine_activity
for each row execute function public.forge_machine_append_only_guard();

drop trigger if exists forge_machine_asset_guard on public.forge_assets;
create trigger forge_machine_asset_guard before update of status on public.forge_assets
for each row execute function public.forge_machine_asset_guard();

drop trigger if exists forge_machine_exclusive_forklift on public.forge_forklifts;
create trigger forge_machine_exclusive_forklift before insert on public.forge_forklifts
for each row execute function public.forge_machine_exclusive_guard();

drop trigger if exists forge_machine_exclusive_crane on public.forge_cranes;
create trigger forge_machine_exclusive_crane before insert on public.forge_cranes
for each row execute function public.forge_machine_exclusive_guard();

-- ---------------------------------------------------------------------------
-- Built-in checklist (pre-use and periodic)
-- ---------------------------------------------------------------------------

select set_config('forge.machine_seed', 'on', false);

insert into public.forge_machine_inspection_items (organization_id, item_key, kind, label, machine_groups, critical, allow_na, sort_order)
values
  (null, 'u_guards', 'pre_use', 'Guards in place, secure and undamaged', null, true, false, 10),
  (null, 'u_devices', 'pre_use', 'Interlocks and presence-sensing devices stop the machine when opened or tripped', null, true, true, 20),
  (null, 'u_estop', 'pre_use', 'Emergency stops work and must be reset before restart', null, true, false, 30),
  (null, 'u_controls', 'pre_use', 'Controls labeled and working; no unexpected start', null, true, false, 40),
  (null, 'u_point', 'pre_use', 'Point-of-operation guarding set for this job', null, true, true, 50),
  (null, 'u_area', 'pre_use', 'Work area clear of scrap, oil and trip hazards', null, false, false, 60),
  (null, 'u_ppe', 'pre_use', 'Required PPE available and worn (eye, hearing, gloves only where allowed)', null, false, false, 70),
  (null, 'u_press_stroke', 'pre_use', 'Clutch, brake and single-stroke work; no repeat or drift', array['press'], true, false, 80),
  (null, 'u_saw_guard', 'pre_use', 'Blade guard, riving knife / spreader and anti-kickback devices in place', array['saw'], true, true, 80),
  (null, 'u_wheel', 'pre_use', 'Wheel free of cracks; work rest within 1/8 in, tongue guard within 1/4 in', array['grinder'], true, false, 80),
  (null, 'u_chuck', 'pre_use', 'Chuck key removed; chip shields and spindle guards in place', array['machining'], true, true, 80),
  (null, 'u_cell', 'pre_use', 'Cell gates, fences and pull cords intact; teach pendant enabling device works', array['automated'], true, true, 80),
  (null, 'p_guards', 'periodic', 'Guards and fasteners inspected; no removed, modified or bypassed guarding', null, true, false, 10),
  (null, 'p_devices', 'periodic', 'Safety devices tested to the manufacturer''s procedure; stopping time measured where required', null, true, true, 20),
  (null, 'p_electrical', 'periodic', 'Electrical enclosures, cords and grounding in good condition', null, true, false, 30),
  (null, 'p_isolation', 'periodic', 'Energy isolation points labeled and lockable', null, true, false, 40),
  (null, 'p_labels', 'periodic', 'Warning labels and operating instructions legible', null, false, false, 50),
  (null, 'p_anchor', 'periodic', 'Machine anchored; no unusual vibration, noise or leaks', null, false, true, 60),
  (null, 'p_press_brake', 'periodic', 'Brake monitor, clutch and brake inspected; inspection certified (1910.217(e))', array['press'], true, false, 70),
  (null, 'p_wheel_speed', 'periodic', 'Wheel speed rating at or above spindle speed; ring test done on mounting (1910.215)', array['grinder'], true, false, 70),
  (null, 'p_saw_blade', 'periodic', 'Blades sharp and true; brakes stop the blade promptly', array['saw'], false, true, 70)
on conflict (item_key) do update
set kind = excluded.kind, label = excluded.label, machine_groups = excluded.machine_groups, critical = excluded.critical,
    allow_na = excluded.allow_na, sort_order = excluded.sort_order;

select set_config('forge.machine_seed', 'off', false);

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

alter table public.forge_machine_settings enable row level security;
alter table public.forge_machines enable row level security;
alter table public.forge_machine_safeguards enable row level security;
alter table public.forge_machine_inspection_items enable row level security;
alter table public.forge_machine_inspections enable row level security;
alter table public.forge_machine_defects enable row level security;
alter table public.forge_machine_assessments enable row level security;
alter table public.forge_machine_assessment_hazards enable row level security;
alter table public.forge_machine_activity enable row level security;
alter table public.forge_machine_notice_log enable row level security;
revoke all on public.forge_machine_settings, public.forge_machines, public.forge_machine_safeguards, public.forge_machine_inspection_items,
  public.forge_machine_inspections, public.forge_machine_defects, public.forge_machine_assessments, public.forge_machine_assessment_hazards,
  public.forge_machine_activity, public.forge_machine_notice_log
  from anon, authenticated;
grant all on public.forge_machine_settings, public.forge_machines, public.forge_machine_safeguards, public.forge_machine_inspection_items,
  public.forge_machine_inspections, public.forge_machine_defects, public.forge_machine_assessments, public.forge_machine_assessment_hazards,
  public.forge_machine_activity, public.forge_machine_notice_log
  to service_role;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_machine_settings_for(uuid)',
    'forge_machine_today(uuid)',
    'forge_machine_interval_days(uuid, text, integer)',
    'forge_machine_log(uuid, uuid, uuid, text, text, uuid, text, jsonb)',
    'forge_machine_standing(uuid, uuid)',
    'forge_machine_create(uuid, uuid, jsonb)',
    'forge_machine_record_inspection(uuid, uuid, text, uuid, uuid, text, date, jsonb, jsonb, text, text, uuid)',
    'forge_machine_report_defect(uuid, uuid, uuid, uuid, text, text, text, boolean, uuid, uuid)',
    'forge_machine_resolve_defect(uuid, uuid, uuid, text, text, boolean)',
    'forge_machine_link_capa(uuid, uuid, text, uuid, uuid)',
    'forge_machine_return_to_service(uuid, uuid, uuid, text)',
    'forge_machine_take_out_of_service(uuid, uuid, uuid, text)',
    'forge_machine_assessment_save(uuid, uuid, uuid, uuid, jsonb, jsonb)',
    'forge_machine_assessment_problems(uuid, uuid)',
    'forge_machine_assessment_transition(uuid, uuid, uuid, text, text)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_machine_workflow_guard() from public, anon, authenticated;
revoke all on function public.forge_machine_append_only_guard() from public, anon, authenticated;
revoke all on function public.forge_machines_guard() from public, anon, authenticated;
revoke all on function public.forge_machine_safeguards_guard() from public, anon, authenticated;
revoke all on function public.forge_machine_inspection_items_guard() from public, anon, authenticated;
revoke all on function public.forge_machine_company_guard() from public, anon, authenticated;
revoke all on function public.forge_machine_asset_guard() from public, anon, authenticated;
revoke all on function public.forge_machine_exclusive_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('machines.view', 'machine_safety', 'View Machine Safety', 'See machines, safeguards, assessments, inspections and defects. Location scope sees its own locations.', 'Machine Safety', 'view', true, true, 'organization', false, false, true, 'normal', 10),
  ('machines.inspect', 'machine_safety', 'Inspect Machines', 'Do pre-use machine inspections and report defects.', 'Machine Safety', 'inspect', true, true, 'organization', false, false, true, 'normal', 20),
  ('machines.assess', 'machine_safety', 'Assess Machine Guarding', 'Write and complete guarding risk assessments and open corrective actions for their hazards.', 'Machine Safety', 'assess', true, true, 'organization', false, false, true, 'normal', 30),
  ('machines.manage', 'machine_safety', 'Manage Machine Safety', 'Add and edit machines and safeguards, record periodic inspections, close defects, take machines out of service and return them, and change the checklist and settings.', 'Machine Safety', 'manage', true, true, 'organization', false, true, true, 'sensitive', 40)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    requires_confirmation = excluded.requires_confirmation, is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level,
    sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('read-only', 'machines.view', 'organization'),
  ('standard-user', 'machines.view', 'location'),
  ('standard-user', 'machines.inspect', 'location'),
  ('supervisor', 'machines.view', 'location'),
  ('supervisor', 'machines.inspect', 'location'),
  ('supervisor', 'machines.assess', 'location'),
  ('safety-manager', 'machines.view', 'organization'),
  ('safety-manager', 'machines.inspect', 'organization'),
  ('safety-manager', 'machines.assess', 'organization'),
  ('safety-manager', 'machines.manage', 'organization'),
  ('company-admin', 'machines.view', 'organization'),
  ('company-admin', 'machines.inspect', 'organization'),
  ('company-admin', 'machines.assess', 'organization'),
  ('company-admin', 'machines.manage', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'machines.view', 'organization'),
  ('employee', 'machines.view', 'location'),
  ('employee', 'machines.inspect', 'location'),
  ('supervisor', 'machines.view', 'location'),
  ('supervisor', 'machines.inspect', 'location'),
  ('supervisor', 'machines.assess', 'location'),
  ('location-administrator', 'machines.view', 'location'),
  ('location-administrator', 'machines.inspect', 'location'),
  ('location-administrator', 'machines.assess', 'location'),
  ('location-administrator', 'machines.manage', 'location'),
  ('company-administrator', 'machines.view', 'organization'),
  ('company-administrator', 'machines.inspect', 'organization'),
  ('company-administrator', 'machines.assess', 'organization'),
  ('company-administrator', 'machines.manage', 'organization'),
  ('company-owner', 'machines.view', 'organization'),
  ('company-owner', 'machines.inspect', 'organization'),
  ('company-owner', 'machines.assess', 'organization'),
  ('company-owner', 'machines.manage', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
