-- Port slice 25: Manufacturing Safety (production lines).
--
-- 1.0 had a generic table of titled rows (industrial_manufacturing_safety_records) and nothing line specific. The parity
-- matrix asks for "production-line safety records, machine/process hazards, inspections, CAPA, LOTO, training and trend
-- analytics". Machines (slice 21), LOTO procedures (slice 4), JSAs, inspections and training already exist in 2.0, so
-- this slice ties them to the production line and adds what is line specific:
--   - Production lines at a location (and department) with their machines (assets, in order), JSAs and required
--     training. LOTO procedures come through the machines (forge_loto_procedures.asset_id).
--   - A line hazard register by station: category, severity x likelihood (5 x 5) before and after controls, controls by
--     the hierarchy (elimination ... PPE), review dates. Two hazards carry a measurement:
--       noise (OSHA 1910.95): an 8-hour TWA of 85 dBA or more needs the hearing conservation program, 90 dBA or more
--         needs feasible engineering or administrative controls; the permitted time at L dBA is 8 / 2^((L-90)/5) h.
--       manual lifting (revised NIOSH lifting equation, Waters 1994, US units): RWL = 51 x HM x VM x DM x AM x FM x CM;
--         lifting index LI = load / RWL; LI over 1 is increased risk, over 3 is high.
--   - A pre-shift startup check per line and shift: guards, emergency stops, interlocks, LOTO devices removed, area,
--     housekeeping, PPE, lighting, leaks, warning devices. A failed critical item (guards, e-stops, interlocks, LOTO
--     removed) puts the line on safety hold. Crew members without current required training are refused (or, when the
--     company allows it, recorded as a problem).
--   - Safety stops (andon pulls for safety): category, station, injury, the line held for categories that need it
--     (injury, guard bypass, fire or smoke, or when the person stopping asks), resumed with a note (a held stop only by
--     a manager), reviewed with root cause, linked to a corrective action and an incident.
--   - Changeovers: guards restored, tools removed, first-piece check; when a machine on the line has a LOTO procedure the
--     changeover records it was used, or the minor servicing exception (1910.147(a)(2)(ii)) with the alternative
--     protection.
--   - A production line walkthrough seeded into Inspections.
--
-- Every table changes only inside the functions below (they set forge.mfg_workflow).

-- ---------------------------------------------------------------------------
-- Feature and menu
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('manufacturing_safety', 'Manufacturing Safety', 'Production lines with their machines, hazards, startup checks, safety stops, changeovers, training and trends.', 'Compliance Programs', 'module', 'enabled', true, true, true, true, false, 185)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'manufacturing_safety'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.manufacturing', f.id, 'menu', 'Manufacturing Safety', 'Manufacturing Safety', 'Production lines, hazards, startup checks, safety stops and changeovers.', '/manufacturing', 'manufacturing', 'Compliance Programs', 185, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "manufacturing.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'manufacturing_safety'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

insert into public.forge_lookup_options (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, v.option_key, v.label, v.description, v.sort_order, true, true
from public.forge_lookup_definitions d
cross join (values
  ('mfg_safety_stop', 'Line safety stop', 'Originated from a safety stop on a production line (Manufacturing Safety).', 150),
  ('mfg_hazard', 'Line hazard', 'Originated from a hazard on a production line (Manufacturing Safety).', 151),
  ('mfg_startup_check', 'Line startup check', 'Originated from a failed startup check on a production line (Manufacturing Safety).', 152)
) as v(option_key, label, description, sort_order)
where d.lookup_key = 'corrective_actions.source_type'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;

-- ---------------------------------------------------------------------------
-- Settings and helpers
-- ---------------------------------------------------------------------------

create table if not exists public.forge_mfg_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  require_startup_check boolean not null default true,
  block_untrained_crew boolean not null default true,
  hazard_review_months integer not null default 12 check (hazard_review_months between 1 and 36),
  stop_review_days integer not null default 3 check (stop_review_days between 1 and 30),
  reminder_days integer not null default 14 check (reminder_days between 1 and 60),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create or replace function public.forge_mfg_settings_for(p_organization_id uuid)
returns public.forge_mfg_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.forge_mfg_settings;
begin
  select * into v from public.forge_mfg_settings where organization_id = p_organization_id;
  if not found then
    v.organization_id := p_organization_id;
    v.require_startup_check := true;
    v.block_untrained_crew := true;
    v.hazard_review_months := 12;
    v.stop_review_days := 3;
    v.reminder_days := 14;
  end if;
  return v;
end;
$$;

create or replace function public.forge_mfg_today(p_organization_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (now() at time zone coalesce((select nullif(timezone, '') from public.organizations where id = p_organization_id), 'America/Chicago'))::date;
$$;

-- Risk band from severity x likelihood (1..25).
create or replace function public.forge_mfg_risk_band(p_severity integer, p_likelihood integer)
returns text
language sql
immutable
as $$
  select case
    when p_severity is null or p_likelihood is null then null
    when p_severity * p_likelihood <= 4 then 'low'
    when p_severity * p_likelihood <= 9 then 'medium'
    when p_severity * p_likelihood <= 16 then 'high'
    else 'critical'
  end;
$$;

-- NIOSH frequency multiplier (Waters 1994, table 5). Frequencies between rows use the next listed row up (the lower
-- multiplier). Duration: short (<= 1 h), moderate (<= 2 h), long (<= 8 h). Over 15 lifts/min is 0.
create or replace function public.forge_mfg_niosh_fm(p_lifts_per_min numeric, p_duration text, p_vertical_in numeric)
returns numeric
language sql
immutable
as $$
  with t(f, s_lo, s_hi, m_lo, m_hi, l_lo, l_hi) as (values
    (0.2, 1.00, 1.00, 0.95, 0.95, 0.85, 0.85),
    (0.5, 0.97, 0.97, 0.92, 0.92, 0.81, 0.81),
    (1, 0.94, 0.94, 0.88, 0.88, 0.75, 0.75),
    (2, 0.91, 0.91, 0.84, 0.84, 0.65, 0.65),
    (3, 0.88, 0.88, 0.79, 0.79, 0.55, 0.55),
    (4, 0.84, 0.84, 0.72, 0.72, 0.45, 0.45),
    (5, 0.80, 0.80, 0.60, 0.60, 0.35, 0.35),
    (6, 0.75, 0.75, 0.50, 0.50, 0.27, 0.27),
    (7, 0.70, 0.70, 0.42, 0.42, 0.22, 0.22),
    (8, 0.60, 0.60, 0.35, 0.35, 0.18, 0.18),
    (9, 0.52, 0.52, 0.30, 0.30, 0.00, 0.15),
    (10, 0.45, 0.45, 0.26, 0.26, 0.00, 0.13),
    (11, 0.41, 0.41, 0.00, 0.23, 0.00, 0.00),
    (12, 0.37, 0.37, 0.00, 0.21, 0.00, 0.00),
    (13, 0.00, 0.34, 0.00, 0.00, 0.00, 0.00),
    (14, 0.00, 0.31, 0.00, 0.00, 0.00, 0.00),
    (15, 0.00, 0.28, 0.00, 0.00, 0.00, 0.00)
  )
  select coalesce((
    select case coalesce(p_duration, 'long')
      when 'short' then case when coalesce(p_vertical_in, 0) < 30 then s_lo else s_hi end
      when 'moderate' then case when coalesce(p_vertical_in, 0) < 30 then m_lo else m_hi end
      else case when coalesce(p_vertical_in, 0) < 30 then l_lo else l_hi end
    end
    from t where t.f >= greatest(coalesce(p_lifts_per_min, 0.2), 0) order by t.f limit 1
  ), 0.00);
$$;

-- Recommended weight limit (lb) from the revised NIOSH lifting equation, US units. Inputs out of range give 0
-- (the lift isn't acceptable as set up). Coupling: good, fair, poor.
create or replace function public.forge_mfg_niosh_rwl(p_h_in numeric, p_v_in numeric, p_d_in numeric, p_a_deg numeric, p_lifts_per_min numeric, p_duration text, p_coupling text)
returns numeric
language sql
immutable
as $$
  select round((51
    * case when p_h_in is null then null when p_h_in <= 10 then 1 when p_h_in > 25 then 0 else 10 / p_h_in end
    * case when p_v_in is null then null when p_v_in > 70 or p_v_in < 0 then 0 else 1 - 0.0075 * abs(p_v_in - 30) end
    * case when p_d_in is null then null when p_d_in <= 10 then 1 when p_d_in > 70 then 0 else 0.82 + 1.8 / p_d_in end
    * case when p_a_deg is null then 1 when p_a_deg > 135 or p_a_deg < 0 then 0 else 1 - 0.0032 * p_a_deg end
    * public.forge_mfg_niosh_fm(p_lifts_per_min, p_duration, p_v_in)
    * case coalesce(p_coupling, 'fair') when 'good' then 1 when 'poor' then 0.90 else case when coalesce(p_v_in, 0) < 30 then 0.95 else 1 end end
  )::numeric, 1);
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.forge_mfg_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  line_number text not null,
  location_id uuid not null references public.locations(id) on delete restrict,
  department_id uuid references public.forge_departments(id) on delete set null,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  line_type text not null default 'assembly' check (line_type in ('assembly','machining','fabrication','welding','packaging','processing','molding','painting','food_processing','other')),
  shifts integer not null default 1 check (shifts between 1 and 4),
  products text check (products is null or char_length(products) <= 1000),
  supervisor_user_id uuid references auth.users(id) on delete set null,
  status text not null default 'active' check (status in ('active','safety_hold','idle','archived')),
  hold_reason text,
  held_at timestamptz,
  last_startup_on date,
  notes text check (notes is null or char_length(notes) <= 4000),
  archived_note text,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, line_number)
);

create unique index if not exists forge_mfg_lines_name_idx on public.forge_mfg_lines (location_id, lower(btrim(name))) where status <> 'archived';
create index if not exists forge_mfg_lines_location_idx on public.forge_mfg_lines (organization_id, location_id, status);

create table if not exists public.forge_mfg_line_machines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  line_id uuid not null references public.forge_mfg_lines(id) on delete cascade,
  asset_id uuid not null references public.forge_assets(id) on delete cascade,
  station text check (station is null or char_length(station) <= 120),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (line_id, asset_id)
);

create table if not exists public.forge_mfg_line_courses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  line_id uuid not null references public.forge_mfg_lines(id) on delete cascade,
  course_id uuid not null references public.forge_training_courses(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (line_id, course_id)
);

create table if not exists public.forge_mfg_line_jsas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  line_id uuid not null references public.forge_mfg_lines(id) on delete cascade,
  jsa_id uuid not null references public.forge_jsas(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (line_id, jsa_id)
);

create table if not exists public.forge_mfg_hazards (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  line_id uuid not null references public.forge_mfg_lines(id) on delete cascade,
  hazard_number text not null,
  station text check (station is null or char_length(station) <= 120),
  asset_id uuid references public.forge_assets(id) on delete set null,
  category text not null check (category in ('caught_in','struck_by','cut_laceration','ergonomic_lifting','ergonomic_repetitive','noise','thermal','chemical','electrical','slip_trip','fall','vehicle','fire_explosion','other')),
  description text not null check (char_length(btrim(description)) between 3 and 2000),
  severity integer not null check (severity between 1 and 5),
  likelihood integer not null check (likelihood between 1 and 5),
  -- [{ "level": "elimination"|"substitution"|"engineering"|"administrative"|"ppe", "text": "..." }]
  controls jsonb not null default '[]'::jsonb check (jsonb_typeof(controls) = 'array'),
  residual_severity integer check (residual_severity between 1 and 5),
  residual_likelihood integer check (residual_likelihood between 1 and 5),
  -- Noise: 8-hour TWA in dBA (OSHA 1910.95).
  noise_twa_dba numeric check (noise_twa_dba between 40 and 140),
  -- Lifting (NIOSH): load and geometry; rwl and lifting index are computed by forge_mfg_hazard_save.
  lift_load_lb numeric check (lift_load_lb > 0 and lift_load_lb <= 500),
  lift_h_in numeric check (lift_h_in >= 0 and lift_h_in <= 60),
  lift_v_in numeric check (lift_v_in >= 0 and lift_v_in <= 120),
  lift_d_in numeric check (lift_d_in >= 0 and lift_d_in <= 120),
  lift_a_deg numeric check (lift_a_deg >= 0 and lift_a_deg <= 180),
  lift_per_min numeric check (lift_per_min >= 0 and lift_per_min <= 30),
  lift_duration text check (lift_duration in ('short','moderate','long')),
  lift_coupling text check (lift_coupling in ('good','fair','poor')),
  lift_rwl_lb numeric,
  lift_index numeric,
  status text not null default 'open' check (status in ('open','controlled','closed')),
  reviewed_on date,
  review_due_on date,
  closed_note text,
  capa_id uuid references public.forge_corrective_actions(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, hazard_number)
);

create index if not exists forge_mfg_hazards_line_idx on public.forge_mfg_hazards (line_id, status);

create table if not exists public.forge_mfg_startup_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  line_id uuid not null references public.forge_mfg_lines(id) on delete cascade,
  check_number text not null,
  check_date date not null,
  shift integer not null check (shift between 1 and 4),
  checked_by_user_id uuid references auth.users(id) on delete set null,
  crew_personnel_ids uuid[] not null default '{}',
  -- { item_key: 'yes' | 'no' | 'na' }, keys from MFG_STARTUP_CHECKLIST in src/lib/forgeManufacturingRules.ts
  answers jsonb not null default '{}'::jsonb check (jsonb_typeof(answers) = 'object'),
  result text not null check (result in ('pass','conditional','hold')),
  problems text[] not null default '{}',
  notes text check (notes is null or char_length(notes) <= 4000),
  capa_id uuid references public.forge_corrective_actions(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, check_number)
);

create index if not exists forge_mfg_startup_checks_line_idx on public.forge_mfg_startup_checks (line_id, check_date desc, created_at desc);

create table if not exists public.forge_mfg_safety_stops (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  line_id uuid not null references public.forge_mfg_lines(id) on delete cascade,
  stop_number text not null,
  occurred_at timestamptz not null,
  station text check (station is null or char_length(station) <= 120),
  asset_id uuid references public.forge_assets(id) on delete set null,
  category text not null check (category in ('near_miss','unsafe_condition','unsafe_act','guard_bypass','machine_fault','injury','fire_smoke','spill_release','other')),
  description text not null check (char_length(btrim(description)) between 3 and 4000),
  injury boolean not null default false,
  holds_line boolean not null default false,
  reported_via text not null default 'app' check (reported_via in ('app','qr')),
  stopped_by_user_id uuid references auth.users(id) on delete set null,
  stopped_by_name text check (stopped_by_name is null or char_length(stopped_by_name) <= 200),
  status text not null default 'open' check (status in ('open','resumed','reviewed')),
  resumed_at timestamptz,
  resumed_by uuid references auth.users(id) on delete set null,
  resume_note text,
  duration_minutes integer,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  root_cause text check (root_cause in ('guarding','procedure','training','maintenance','design','housekeeping','behavior','material','other')),
  review_note text,
  capa_id uuid references public.forge_corrective_actions(id) on delete set null,
  incident_id uuid references public.forge_incidents(id) on delete set null,
  photo_paths text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, stop_number)
);

create index if not exists forge_mfg_safety_stops_line_idx on public.forge_mfg_safety_stops (line_id, occurred_at desc);
create index if not exists forge_mfg_safety_stops_open_idx on public.forge_mfg_safety_stops (organization_id, status) where status <> 'reviewed';

create table if not exists public.forge_mfg_changeovers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  line_id uuid not null references public.forge_mfg_lines(id) on delete cascade,
  changeover_number text not null,
  changed_on date not null,
  from_product text check (from_product is null or char_length(from_product) <= 200),
  to_product text not null check (char_length(btrim(to_product)) between 1 and 200),
  energy_control text not null check (energy_control in ('loto','minor_servicing','not_needed')),
  loto_procedure_id uuid references public.forge_loto_procedures(id) on delete set null,
  alternative_protection text check (alternative_protection is null or char_length(alternative_protection) <= 1000),
  guards_restored boolean not null,
  tools_removed boolean not null,
  first_piece_ok boolean not null,
  completed_by_user_id uuid references auth.users(id) on delete set null,
  notes text check (notes is null or char_length(notes) <= 4000),
  created_at timestamptz not null default now(),
  unique (organization_id, changeover_number)
);

create index if not exists forge_mfg_changeovers_line_idx on public.forge_mfg_changeovers (line_id, changed_on desc);

create table if not exists public.forge_mfg_activity (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  line_id uuid,
  subject_kind text not null check (subject_kind in ('line','hazard','startup_check','safety_stop','changeover')),
  subject_id uuid not null,
  action text not null,
  message text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists forge_mfg_activity_line_idx on public.forge_mfg_activity (line_id, created_at desc);
create index if not exists forge_mfg_activity_subject_idx on public.forge_mfg_activity (organization_id, subject_kind, subject_id, created_at desc);

create table if not exists public.forge_mfg_notice_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  subject_kind text not null check (subject_kind in ('hazard_review','stop_review','startup_missing','line_hold','training_gap')),
  subject_id uuid not null,
  stage text not null check (stage in ('due_soon','overdue','open')),
  due_on date,
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  notification_event_id uuid,
  sent_at timestamptz not null default now(),
  unique nulls not distinct (organization_id, subject_kind, subject_id, stage, due_on, recipient_user_id)
);

create or replace function public.forge_mfg_log(p_organization_id uuid, p_line uuid, p_kind text, p_subject uuid, p_action text, p_message text, p_actor uuid, p_metadata jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_mfg_activity (organization_id, line_id, subject_kind, subject_id, action, message, actor_user_id, metadata)
  values (p_organization_id, p_line, p_kind, p_subject, p_action, p_message, p_actor, coalesce(p_metadata, '{}'::jsonb));
$$;

-- Next number like SS-2026-00001 (yearly) or LN-0001 / HZ-0001 (running).
create or replace function public.forge_mfg_next_number(p_organization_id uuid, p_table text, p_column text, p_prefix text, p_yearly boolean)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stem text := p_prefix || '-' || case when p_yearly then to_char(now(), 'YYYY') || '-' else '' end;
  v_max integer;
begin
  perform pg_advisory_xact_lock(hashtext('forge_mfg_number:' || p_table || ':' || p_organization_id::text));
  execute format('select max(substring(%I from %s)::integer) from public.%I where organization_id = $1 and %I ~ $2', p_column, length(v_stem) + 1, p_table, p_column)
  into v_max using p_organization_id, '^' || v_stem || '[0-9]+$';
  return v_stem || lpad((coalesce(v_max, 0) + 1)::text, case when p_yearly then 5 else 4 end, '0');
end;
$$;

-- A line is on safety hold while a stop that holds it is open, or its latest startup check failed a critical item.
create or replace function public.forge_mfg_line_refresh(p_line_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line public.forge_mfg_lines;
  v_stop public.forge_mfg_safety_stops;
  v_check public.forge_mfg_startup_checks;
  v_next text;
  v_reason text;
begin
  select * into v_line from public.forge_mfg_lines where id = p_line_id;
  if not found or v_line.status in ('archived') then
    return v_line.status;
  end if;
  select * into v_stop from public.forge_mfg_safety_stops where line_id = p_line_id and status = 'open' and holds_line order by occurred_at desc limit 1;
  select * into v_check from public.forge_mfg_startup_checks where line_id = p_line_id order by check_date desc, created_at desc, check_number desc limit 1;
  if v_stop.id is not null then
    v_next := 'safety_hold';
    v_reason := 'Safety stop ' || v_stop.stop_number || ' is open.';
  elsif v_check.id is not null and v_check.result = 'hold' then
    v_next := 'safety_hold';
    v_reason := 'Startup check ' || v_check.check_number || ' failed: ' || array_to_string(v_check.problems, ' ');
  else
    v_next := case when v_line.status = 'idle' then 'idle' else 'active' end;
    v_reason := null;
  end if;
  if v_next is distinct from v_line.status or v_reason is distinct from v_line.hold_reason then
    update public.forge_mfg_lines set status = v_next, hold_reason = v_reason,
      held_at = case when v_next = 'safety_hold' then coalesce(case when v_line.status = 'safety_hold' then v_line.held_at end, now()) else null end,
      updated_at = now()
    where id = p_line_id;
  end if;
  return v_next;
end;
$$;

-- Crew members without current required training for the line: [{ personnel_id, name, course_id, course }].
create or replace function public.forge_mfg_crew_gaps(p_organization_id uuid, p_line_id uuid, p_personnel uuid[])
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('personnel_id', p.id, 'name', btrim(coalesce(nullif(p.preferred_name, ''), p.first_name) || ' ' || p.last_name),
    'course_id', c.id, 'course', c.title) order by p.last_name, p.first_name, c.title), '[]'::jsonb)
  from public.forge_personnel p
  join public.forge_mfg_line_courses lc on lc.line_id = p_line_id
  join public.forge_training_courses c on c.id = lc.course_id
  where p.organization_id = p_organization_id and p.id = any(coalesce(p_personnel, '{}'))
    and not exists (
      select 1 from public.forge_training_completions tc
      where tc.organization_id = p_organization_id and tc.personnel_id = p.id and tc.course_id = c.id
        and tc.result in ('passed', 'completed') and tc.approval_status = 'approved' and tc.archived_at is null
        and (tc.expires_at is null or tc.expires_at >= public.forge_mfg_today(p_organization_id))
    );
$$;

-- ---------------------------------------------------------------------------
-- Production line walkthrough (Inspections module template)
-- ---------------------------------------------------------------------------

create or replace function public.forge_mfg_ensure_templates(p_organization_id uuid, p_actor_user_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_template uuid;
begin
  select id into v_template from public.forge_inspection_templates where organization_id = p_organization_id and template_key = 'mfg_production_line';
  if v_template is not null then
    return 0;
  end if;
  insert into public.forge_inspection_templates (organization_id, template_key, name, description, inspection_type, version, is_active, settings, created_by, updated_by)
  values (p_organization_id, 'mfg_production_line', 'Production Line Safety Walkthrough', 'Monthly walkthrough of a production line: guarding, energy control, ergonomics, noise, housekeeping and exits.',
    'manufacturing', 1, true, jsonb_build_object('source', 'manufacturing_safety'), p_actor_user_id, p_actor_user_id)
  returning id into v_template;
  insert into public.forge_inspection_template_items (organization_id, template_id, item_key, section_key, section_label, prompt, guidance, response_type, sort_order, is_required, finding_on)
  select p_organization_id, v_template, i.item_key, i.section_key, i.section_label, i.prompt, i.guidance, 'pass_fail_na', i.sort_order, true, array['fail']
  from (values
    ('point_of_operation', 'guarding', 'Guarding', 'Point-of-operation guards are in place, adjusted and not bypassed.', '1910.212(a)(3)', 10),
    ('power_transmission', 'guarding', 'Guarding', 'Belts, pulleys, chains, gears and shafts are fully enclosed.', '1910.219', 20),
    ('estops', 'guarding', 'Guarding', 'Emergency stops are reachable from each station, marked and working.', 'ANSI B11.19, NFPA 79', 30),
    ('loto_posted', 'energy', 'Energy control', 'LOTO procedures are posted or available at each machine, and locks and tags are on hand.', '1910.147(c)(4), (c)(5)', 40),
    ('ergonomics', 'ergonomics', 'Ergonomics', 'Work heights, reaches and lifts are within the line''s assessments; lift assists are used and working.', 'NIOSH lifting equation', 50),
    ('noise', 'health', 'Health', 'Hearing protection is worn and stocked where noise is 85 dBA or more; areas are posted.', '1910.95(i)', 60),
    ('chemicals', 'health', 'Health', 'Chemicals on the line are labeled and their SDS are available.', '1910.1200(f), (g)', 70),
    ('housekeeping', 'housekeeping', 'Housekeeping', 'Floors are clear of scrap, oil, coolant and trip hazards; walkways are marked.', '1910.22(a)', 80),
    ('electrical', 'electrical', 'Electrical', 'Panels have 36 in of clearance; cords and plugs are undamaged; no open boxes.', '1910.303(g), 1910.305', 90),
    ('exits', 'egress', 'Exits', 'Exit routes from the line are unobstructed and marked.', '1910.37(a)(3), (b)', 100)
  ) as i(item_key, section_key, section_label, prompt, guidance, sort_order);
  return 1;
end;
$$;

-- ---------------------------------------------------------------------------
-- Workflow functions
-- ---------------------------------------------------------------------------

create or replace function public.forge_mfg_line_save(p_organization_id uuid, p_actor_user_id uuid, p_line_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_line_id;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_department uuid := nullif(p_data->>'department_id', '')::uuid;
  v_supervisor uuid := nullif(p_data->>'supervisor_user_id', '')::uuid;
  v_number text;
  v_old public.forge_mfg_lines;
  v_asset jsonb;
  v_course text;
  v_jsa text;
  v_order integer := 0;
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  if v_location is null or not exists (select 1 from public.locations where id = v_location and organization_id = p_organization_id) then
    raise exception 'Choose the location.' using errcode = '22023';
  end if;
  if v_department is not null and not exists (select 1 from public.forge_departments where id = v_department and organization_id = p_organization_id and (location_id is null or location_id = v_location)) then
    raise exception 'That department isn''t at this location.' using errcode = '22023';
  end if;
  if v_supervisor is not null and not exists (select 1 from public.organization_memberships where organization_id = p_organization_id and user_id = v_supervisor and is_active) then
    raise exception 'The supervisor must be an active member of the company.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_data->>'name', '')), '') is null then
    raise exception 'Name the line.' using errcode = '22023';
  end if;

  if v_id is null then
    v_number := public.forge_mfg_next_number(p_organization_id, 'forge_mfg_lines', 'line_number', 'LN', false);
    insert into public.forge_mfg_lines (organization_id, line_number, location_id, department_id, name, line_type, shifts, products, supervisor_user_id, notes, created_by, updated_by)
    values (p_organization_id, v_number, v_location, v_department, btrim(p_data->>'name'), coalesce(nullif(p_data->>'line_type', ''), 'assembly'),
      coalesce(nullif(p_data->>'shifts', '')::integer, 1), nullif(btrim(coalesce(p_data->>'products', '')), ''), v_supervisor,
      nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_mfg_log(p_organization_id, v_id, 'line', v_id, 'created', 'Line ' || v_number || ' added: ' || btrim(p_data->>'name'), p_actor_user_id);
  else
    select * into v_old from public.forge_mfg_lines where id = v_id and organization_id = p_organization_id for update;
    if not found or v_old.status = 'archived' then
      raise exception 'Line not found.' using errcode = 'P0002';
    end if;
    update public.forge_mfg_lines set location_id = v_location, department_id = v_department, name = btrim(p_data->>'name'),
      line_type = coalesce(nullif(p_data->>'line_type', ''), 'assembly'), shifts = coalesce(nullif(p_data->>'shifts', '')::integer, 1),
      products = nullif(btrim(coalesce(p_data->>'products', '')), ''), supervisor_user_id = v_supervisor,
      status = case when v_old.status = 'safety_hold' then 'safety_hold' when coalesce((p_data->>'idle')::boolean, false) then 'idle' else 'active' end,
      notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''), updated_by = p_actor_user_id, updated_at = now()
    where id = v_id;
    perform public.forge_mfg_log(p_organization_id, v_id, 'line', v_id, 'updated', 'Line updated', p_actor_user_id);
  end if;

  -- Machines in order ([{ asset_id, station }]), required courses and JSAs, when given.
  if p_data ? 'machines' then
    delete from public.forge_mfg_line_machines where line_id = v_id;
    for v_asset in select * from jsonb_array_elements(coalesce(p_data->'machines', '[]'::jsonb))
    loop
      if not exists (select 1 from public.forge_assets where id = (v_asset->>'asset_id')::uuid and organization_id = p_organization_id and retired_at is null) then
        raise exception 'A machine on the line wasn''t found or is retired.' using errcode = '22023';
      end if;
      v_order := v_order + 1;
      insert into public.forge_mfg_line_machines (organization_id, line_id, asset_id, station, sort_order)
      values (p_organization_id, v_id, (v_asset->>'asset_id')::uuid, nullif(btrim(coalesce(v_asset->>'station', '')), ''), v_order)
      on conflict (line_id, asset_id) do nothing;
    end loop;
  end if;
  if p_data ? 'course_ids' then
    delete from public.forge_mfg_line_courses where line_id = v_id;
    for v_course in select * from jsonb_array_elements_text(coalesce(p_data->'course_ids', '[]'::jsonb))
    loop
      if not exists (select 1 from public.forge_training_courses where id = v_course::uuid and organization_id = p_organization_id) then
        raise exception 'A required course wasn''t found.' using errcode = '22023';
      end if;
      insert into public.forge_mfg_line_courses (organization_id, line_id, course_id) values (p_organization_id, v_id, v_course::uuid) on conflict do nothing;
    end loop;
  end if;
  if p_data ? 'jsa_ids' then
    delete from public.forge_mfg_line_jsas where line_id = v_id;
    for v_jsa in select * from jsonb_array_elements_text(coalesce(p_data->'jsa_ids', '[]'::jsonb))
    loop
      if not exists (select 1 from public.forge_jsas where id = v_jsa::uuid and organization_id = p_organization_id and archived_at is null) then
        raise exception 'A JSA wasn''t found.' using errcode = '22023';
      end if;
      insert into public.forge_mfg_line_jsas (organization_id, line_id, jsa_id) values (p_organization_id, v_id, v_jsa::uuid) on conflict do nothing;
    end loop;
  end if;
  perform public.forge_mfg_line_refresh(v_id);
  return v_id;
end;
$$;

create or replace function public.forge_mfg_line_archive(p_organization_id uuid, p_actor_user_id uuid, p_line_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  if v_note is null then
    raise exception 'Say why the line is retired.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_mfg_safety_stops where line_id = p_line_id and status = 'open') then
    raise exception 'Resume or close the open safety stops first.' using errcode = '22023';
  end if;
  update public.forge_mfg_lines set status = 'archived', archived_note = v_note, hold_reason = null, held_at = null, updated_by = p_actor_user_id, updated_at = now()
  where id = p_line_id and organization_id = p_organization_id and status <> 'archived';
  if not found then
    raise exception 'Line not found.' using errcode = 'P0002';
  end if;
  perform public.forge_mfg_log(p_organization_id, p_line_id, 'line', p_line_id, 'archived', 'Line retired: ' || v_note, p_actor_user_id);
end;
$$;

-- Add or update a hazard. Computes the NIOSH RWL and lifting index for a lifting hazard, the review due date, and
-- refuses a residual risk higher than the initial one.
create or replace function public.forge_mfg_hazard_save(p_organization_id uuid, p_actor_user_id uuid, p_hazard_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_hazard_id;
  v_line public.forge_mfg_lines;
  v_old public.forge_mfg_hazards;
  v_settings public.forge_mfg_settings := public.forge_mfg_settings_for(p_organization_id);
  v_line_id uuid := nullif(p_data->>'line_id', '')::uuid;
  v_asset uuid := nullif(p_data->>'asset_id', '')::uuid;
  v_category text := coalesce(p_data->>'category', '');
  v_sev integer := nullif(p_data->>'severity', '')::integer;
  v_like integer := nullif(p_data->>'likelihood', '')::integer;
  v_rsev integer := nullif(p_data->>'residual_severity', '')::integer;
  v_rlike integer := nullif(p_data->>'residual_likelihood', '')::integer;
  v_controls jsonb := coalesce(p_data->'controls', '[]'::jsonb);
  v_control jsonb;
  v_noise numeric := nullif(p_data->>'noise_twa_dba', '')::numeric;
  v_load numeric := nullif(p_data->>'lift_load_lb', '')::numeric;
  v_rwl numeric;
  v_li numeric;
  v_reviewed date := coalesce(nullif(p_data->>'reviewed_on', '')::date, public.forge_mfg_today(p_organization_id));
  v_number text;
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  if v_id is not null then
    select * into v_old from public.forge_mfg_hazards where id = v_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'Hazard not found.' using errcode = 'P0002';
    end if;
    if v_old.status = 'closed' then
      raise exception 'A closed hazard can''t be changed; add a new one.' using errcode = '22023';
    end if;
    v_line_id := v_old.line_id;
  end if;
  select * into v_line from public.forge_mfg_lines where id = v_line_id and organization_id = p_organization_id and status <> 'archived';
  if not found then
    raise exception 'Line not found.' using errcode = 'P0002';
  end if;
  if v_asset is not null and not exists (select 1 from public.forge_mfg_line_machines where line_id = v_line.id and asset_id = v_asset) then
    raise exception 'That machine isn''t on this line.' using errcode = '22023';
  end if;
  if v_category not in ('caught_in','struck_by','cut_laceration','ergonomic_lifting','ergonomic_repetitive','noise','thermal','chemical','electrical','slip_trip','fall','vehicle','fire_explosion','other') then
    raise exception 'Choose the kind of hazard.' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_data->>'description', ''))) < 3 then
    raise exception 'Describe the hazard.' using errcode = '22023';
  end if;
  if v_sev is null or v_like is null or v_sev not between 1 and 5 or v_like not between 1 and 5 then
    raise exception 'Rate severity and likelihood from 1 to 5.' using errcode = '22023';
  end if;
  if (v_rsev is null) <> (v_rlike is null) then
    raise exception 'Rate both residual severity and likelihood, or neither.' using errcode = '22023';
  end if;
  if v_rsev is not null and v_rsev * v_rlike > v_sev * v_like then
    raise exception 'The residual risk can''t be higher than the risk before controls.' using errcode = '22023';
  end if;
  if jsonb_typeof(v_controls) <> 'array' then
    raise exception 'Controls must be a list.' using errcode = '22023';
  end if;
  for v_control in select * from jsonb_array_elements(v_controls)
  loop
    if coalesce(v_control->>'level', '') not in ('elimination','substitution','engineering','administrative','ppe') or length(btrim(coalesce(v_control->>'text', ''))) < 2 then
      raise exception 'Each control needs its level (elimination to PPE) and what it is.' using errcode = '22023';
    end if;
  end loop;
  if v_rsev is not null and jsonb_array_length(v_controls) = 0 then
    raise exception 'List the controls that bring the risk down to the residual rating.' using errcode = '22023';
  end if;
  if v_category = 'noise' and v_noise is null then
    raise exception 'Give the 8-hour TWA noise level (dBA).' using errcode = '22023';
  end if;
  if v_category = 'ergonomic_lifting' and v_load is not null then
    if nullif(p_data->>'lift_h_in', '') is null or nullif(p_data->>'lift_v_in', '') is null or nullif(p_data->>'lift_d_in', '') is null
       or nullif(p_data->>'lift_per_min', '') is null then
      raise exception 'For the lifting equation give the horizontal and vertical distances, the travel distance and the lifts per minute.' using errcode = '22023';
    end if;
    v_rwl := public.forge_mfg_niosh_rwl(nullif(p_data->>'lift_h_in', '')::numeric, nullif(p_data->>'lift_v_in', '')::numeric, nullif(p_data->>'lift_d_in', '')::numeric,
      nullif(p_data->>'lift_a_deg', '')::numeric, nullif(p_data->>'lift_per_min', '')::numeric, coalesce(nullif(p_data->>'lift_duration', ''), 'long'),
      coalesce(nullif(p_data->>'lift_coupling', ''), 'fair'));
    v_li := case when v_rwl > 0 then round(v_load / v_rwl, 2) else 99 end;
  end if;
  if v_reviewed > public.forge_mfg_today(p_organization_id) then
    raise exception 'The review date can''t be in the future.' using errcode = '22023';
  end if;

  if v_id is null then
    v_number := public.forge_mfg_next_number(p_organization_id, 'forge_mfg_hazards', 'hazard_number', 'HZ', false);
    insert into public.forge_mfg_hazards (organization_id, line_id, hazard_number, station, asset_id, category, description, severity, likelihood, controls,
      residual_severity, residual_likelihood, noise_twa_dba, lift_load_lb, lift_h_in, lift_v_in, lift_d_in, lift_a_deg, lift_per_min, lift_duration, lift_coupling,
      lift_rwl_lb, lift_index, status, reviewed_on, review_due_on, created_by, updated_by)
    values (p_organization_id, v_line.id, v_number, nullif(btrim(coalesce(p_data->>'station', '')), ''), v_asset, v_category, btrim(p_data->>'description'), v_sev, v_like, v_controls,
      v_rsev, v_rlike, case when v_category = 'noise' then v_noise end,
      case when v_category = 'ergonomic_lifting' then v_load end,
      case when v_category = 'ergonomic_lifting' then nullif(p_data->>'lift_h_in', '')::numeric end,
      case when v_category = 'ergonomic_lifting' then nullif(p_data->>'lift_v_in', '')::numeric end,
      case when v_category = 'ergonomic_lifting' then nullif(p_data->>'lift_d_in', '')::numeric end,
      case when v_category = 'ergonomic_lifting' then nullif(p_data->>'lift_a_deg', '')::numeric end,
      case when v_category = 'ergonomic_lifting' then nullif(p_data->>'lift_per_min', '')::numeric end,
      case when v_category = 'ergonomic_lifting' and v_load is not null then coalesce(nullif(p_data->>'lift_duration', ''), 'long') end,
      case when v_category = 'ergonomic_lifting' and v_load is not null then coalesce(nullif(p_data->>'lift_coupling', ''), 'fair') end,
      v_rwl, v_li, case when v_rsev is not null then 'controlled' else 'open' end, v_reviewed,
      (v_reviewed + make_interval(months => v_settings.hazard_review_months))::date, p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_mfg_log(p_organization_id, v_line.id, 'hazard', v_id, 'created', 'Hazard ' || v_number || ' added: ' || left(btrim(p_data->>'description'), 200), p_actor_user_id,
      jsonb_build_object('risk', v_sev * v_like, 'lift_index', v_li, 'noise_twa_dba', v_noise));
  else
    update public.forge_mfg_hazards set station = nullif(btrim(coalesce(p_data->>'station', '')), ''), asset_id = v_asset, category = v_category,
      description = btrim(p_data->>'description'), severity = v_sev, likelihood = v_like, controls = v_controls, residual_severity = v_rsev, residual_likelihood = v_rlike,
      noise_twa_dba = case when v_category = 'noise' then v_noise end,
      lift_load_lb = case when v_category = 'ergonomic_lifting' then v_load end,
      lift_h_in = case when v_category = 'ergonomic_lifting' then nullif(p_data->>'lift_h_in', '')::numeric end,
      lift_v_in = case when v_category = 'ergonomic_lifting' then nullif(p_data->>'lift_v_in', '')::numeric end,
      lift_d_in = case when v_category = 'ergonomic_lifting' then nullif(p_data->>'lift_d_in', '')::numeric end,
      lift_a_deg = case when v_category = 'ergonomic_lifting' then nullif(p_data->>'lift_a_deg', '')::numeric end,
      lift_per_min = case when v_category = 'ergonomic_lifting' then nullif(p_data->>'lift_per_min', '')::numeric end,
      lift_duration = case when v_category = 'ergonomic_lifting' and v_load is not null then coalesce(nullif(p_data->>'lift_duration', ''), 'long') end,
      lift_coupling = case when v_category = 'ergonomic_lifting' and v_load is not null then coalesce(nullif(p_data->>'lift_coupling', ''), 'fair') end,
      lift_rwl_lb = v_rwl, lift_index = v_li, status = case when v_rsev is not null then 'controlled' else 'open' end,
      reviewed_on = greatest(v_old.reviewed_on, v_reviewed),
      review_due_on = (greatest(v_old.reviewed_on, v_reviewed) + make_interval(months => v_settings.hazard_review_months))::date,
      updated_by = p_actor_user_id, updated_at = now()
    where id = v_id;
    perform public.forge_mfg_log(p_organization_id, v_line.id, 'hazard', v_id, 'reviewed', 'Hazard ' || v_old.hazard_number || ' reviewed', p_actor_user_id,
      jsonb_build_object('risk', v_sev * v_like, 'residual', v_rsev * v_rlike, 'lift_index', v_li));
  end if;
  return v_id;
end;
$$;

create or replace function public.forge_mfg_hazard_close(p_organization_id uuid, p_actor_user_id uuid, p_hazard_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_hazard public.forge_mfg_hazards;
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  if v_note is null then
    raise exception 'Say why the hazard no longer exists (for example the station was removed).' using errcode = '22023';
  end if;
  update public.forge_mfg_hazards set status = 'closed', closed_note = v_note, updated_by = p_actor_user_id, updated_at = now()
  where id = p_hazard_id and organization_id = p_organization_id and status <> 'closed'
  returning * into v_hazard;
  if not found then
    raise exception 'Hazard not found.' using errcode = 'P0002';
  end if;
  perform public.forge_mfg_log(p_organization_id, v_hazard.line_id, 'hazard', p_hazard_id, 'closed', 'Hazard ' || v_hazard.hazard_number || ' closed: ' || v_note, p_actor_user_id);
end;
$$;

-- Pre-shift startup check. Critical items: guards, e_stops, interlocks, loto_removed. Returns the check id.
create or replace function public.forge_mfg_startup_check(p_organization_id uuid, p_actor_user_id uuid, p_line_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line public.forge_mfg_lines;
  v_settings public.forge_mfg_settings := public.forge_mfg_settings_for(p_organization_id);
  v_answers jsonb := coalesce(p_data->'answers', '{}'::jsonb);
  v_shift integer := nullif(p_data->>'shift', '')::integer;
  v_date date := coalesce(nullif(p_data->>'check_date', '')::date, public.forge_mfg_today(p_organization_id));
  v_crew uuid[] := '{}';
  v_gaps jsonb;
  v_gap jsonb;
  v_problems text[] := '{}';
  v_critical boolean := false;
  v_result text;
  v_number text;
  v_id uuid;
  v_key text;
  v_labels jsonb := jsonb_build_object(
    'guards', 'Guards aren''t in place.', 'e_stops', 'An emergency stop failed its test.', 'interlocks', 'A guard interlock failed its test.',
    'loto_removed', 'Locks, tags or tools are still on the line.', 'area_clear', 'The line area isn''t clear of people and material.',
    'housekeeping', 'Housekeeping isn''t acceptable (spills, scrap or trip hazards).', 'ppe', 'Required PPE isn''t available.',
    'lighting', 'Lighting is inadequate.', 'leaks', 'There are hydraulic, air or fluid leaks.', 'warning_devices', 'Horns, beacons or light curtains aren''t working.');
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  select * into v_line from public.forge_mfg_lines where id = p_line_id and organization_id = p_organization_id and status <> 'archived';
  if not found then
    raise exception 'Line not found.' using errcode = 'P0002';
  end if;
  if v_shift is null or v_shift < 1 or v_shift > v_line.shifts then
    raise exception 'Choose the shift (1 to %).', v_line.shifts using errcode = '22023';
  end if;
  if v_date > public.forge_mfg_today(p_organization_id) or v_date < public.forge_mfg_today(p_organization_id) - 1 then
    raise exception 'A startup check is for today''s shift (or last night''s).' using errcode = '22023';
  end if;
  foreach v_key in array array['guards','e_stops','interlocks','loto_removed','area_clear','housekeeping','ppe','lighting','leaks','warning_devices']
  loop
    if coalesce(v_answers->>v_key, '') not in ('yes','no','na') then
      raise exception 'Answer every check before the line starts.' using errcode = '22023';
    end if;
    if v_answers->>v_key = 'na' and v_key in ('guards','e_stops','loto_removed') then
      raise exception 'Guards, emergency stops and lock removal can''t be not applicable.' using errcode = '22023';
    end if;
    if v_answers->>v_key = 'no' then
      v_problems := array_append(v_problems, (v_labels->>v_key)::text);
      if v_key in ('guards','e_stops','interlocks','loto_removed') then
        v_critical := true;
      end if;
    end if;
  end loop;

  if jsonb_typeof(p_data->'crew') = 'array' then
    select coalesce(array_agg(distinct x::uuid), '{}') into v_crew from jsonb_array_elements_text(p_data->'crew') x;
  end if;
  if exists (select 1 from unnest(v_crew) c where not exists (select 1 from public.forge_personnel p where p.id = c and p.organization_id = p_organization_id and p.archived_at is null)) then
    raise exception 'A crew member wasn''t found.' using errcode = '22023';
  end if;
  v_gaps := public.forge_mfg_crew_gaps(p_organization_id, p_line_id, v_crew);
  if jsonb_array_length(v_gaps) > 0 then
    if v_settings.block_untrained_crew then
      raise exception '% has no current % training for this line.', (v_gaps->0)->>'name', (v_gaps->0)->>'course' using errcode = '22023';
    end if;
    for v_gap in select * from jsonb_array_elements(v_gaps)
    loop
      v_problems := array_append(v_problems, (v_gap->>'name' || ' has no current ' || (v_gap->>'course') || ' training.')::text);
    end loop;
  end if;

  v_result := case when v_critical then 'hold' when cardinality(v_problems) > 0 then 'conditional' else 'pass' end;
  v_number := public.forge_mfg_next_number(p_organization_id, 'forge_mfg_startup_checks', 'check_number', 'SC', true);
  insert into public.forge_mfg_startup_checks (organization_id, line_id, check_number, check_date, shift, checked_by_user_id, crew_personnel_ids, answers, result, problems, notes)
  values (p_organization_id, p_line_id, v_number, v_date, v_shift, p_actor_user_id, v_crew, v_answers, v_result, v_problems, nullif(btrim(coalesce(p_data->>'notes', '')), ''))
  returning id into v_id;
  update public.forge_mfg_lines set last_startup_on = greatest(coalesce(last_startup_on, v_date), v_date), updated_at = now() where id = p_line_id;
  perform public.forge_mfg_log(p_organization_id, p_line_id, 'startup_check', v_id, v_result,
    'Shift ' || v_shift || ' startup: ' || case v_result when 'pass' then 'all clear' when 'conditional' then 'started with problems. ' || array_to_string(v_problems, ' ') else 'line held. ' || array_to_string(v_problems, ' ') end,
    p_actor_user_id, jsonb_build_object('crew', to_jsonb(v_crew)));
  perform public.forge_mfg_line_refresh(p_line_id);
  return v_id;
end;
$$;

-- Report a safety stop. The actor may be null (from a QR code) with stopped_by_name. Injury, guard bypass and fire or
-- smoke always hold the line; otherwise the person stopping chooses.
create or replace function public.forge_mfg_report_stop(p_organization_id uuid, p_actor_user_id uuid, p_line_id uuid, p_via text, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line public.forge_mfg_lines;
  v_category text := coalesce(p_data->>'category', '');
  v_asset uuid := nullif(p_data->>'asset_id', '')::uuid;
  v_at timestamptz := coalesce(nullif(p_data->>'occurred_at', '')::timestamptz, now());
  v_injury boolean := coalesce((p_data->>'injury')::boolean, false) or v_category = 'injury';
  v_hold boolean;
  v_name text := nullif(btrim(coalesce(p_data->>'stopped_by_name', '')), '');
  v_number text;
  v_id uuid;
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  select * into v_line from public.forge_mfg_lines where id = p_line_id and organization_id = p_organization_id and status <> 'archived';
  if not found then
    raise exception 'Line not found.' using errcode = 'P0002';
  end if;
  if v_category not in ('near_miss','unsafe_condition','unsafe_act','guard_bypass','machine_fault','injury','fire_smoke','spill_release','other') then
    raise exception 'Choose why the line was stopped.' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_data->>'description', ''))) < 3 then
    raise exception 'Say what happened.' using errcode = '22023';
  end if;
  if p_actor_user_id is null and v_name is null then
    raise exception 'Give your name.' using errcode = '22023';
  end if;
  if v_at > now() + interval '5 minutes' or v_at < now() - interval '7 days' then
    raise exception 'The time must be within the last 7 days.' using errcode = '22023';
  end if;
  if v_asset is not null and not exists (select 1 from public.forge_mfg_line_machines where line_id = p_line_id and asset_id = v_asset) then
    raise exception 'That machine isn''t on this line.' using errcode = '22023';
  end if;
  v_hold := v_injury or v_category in ('guard_bypass','fire_smoke') or coalesce((p_data->>'holds_line')::boolean, false);
  v_number := public.forge_mfg_next_number(p_organization_id, 'forge_mfg_safety_stops', 'stop_number', 'SS', true);
  insert into public.forge_mfg_safety_stops (organization_id, line_id, stop_number, occurred_at, station, asset_id, category, description, injury, holds_line,
    reported_via, stopped_by_user_id, stopped_by_name)
  values (p_organization_id, p_line_id, v_number, v_at, nullif(btrim(coalesce(p_data->>'station', '')), ''), v_asset, v_category, btrim(p_data->>'description'),
    v_injury, v_hold, case when p_via = 'qr' then 'qr' else 'app' end, p_actor_user_id, v_name)
  returning id into v_id;
  perform public.forge_mfg_log(p_organization_id, p_line_id, 'safety_stop', v_id, 'stopped',
    'Safety stop ' || v_number || case when v_hold then ' (line held)' else '' end || ': ' || left(btrim(p_data->>'description'), 300),
    p_actor_user_id, jsonb_build_object('category', v_category, 'injury', v_injury, 'via', p_via, 'name', v_name));
  perform public.forge_mfg_line_refresh(p_line_id);
  return v_id;
end;
$$;

-- Resume after a stop. A stop that holds the line is resumed only by a manager (p_is_manager, checked by the server).
create or replace function public.forge_mfg_resume_stop(p_organization_id uuid, p_actor_user_id uuid, p_stop_id uuid, p_note text, p_is_manager boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stop public.forge_mfg_safety_stops;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  select * into v_stop from public.forge_mfg_safety_stops where id = p_stop_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Safety stop not found.' using errcode = 'P0002';
  end if;
  if v_stop.status <> 'open' then
    raise exception 'The line has already resumed after this stop.' using errcode = '22023';
  end if;
  if v_note is null then
    raise exception 'Say what was done before the line restarted.' using errcode = '22023';
  end if;
  if v_stop.holds_line and not coalesce(p_is_manager, false) then
    raise exception 'This stop holds the line: a manager must release it.' using errcode = '42501';
  end if;
  update public.forge_mfg_safety_stops set status = 'resumed', resumed_at = now(), resumed_by = p_actor_user_id, resume_note = v_note,
    duration_minutes = greatest(0, round(extract(epoch from (now() - v_stop.occurred_at)) / 60))::integer, updated_at = now()
  where id = v_stop.id;
  perform public.forge_mfg_log(p_organization_id, v_stop.line_id, 'safety_stop', v_stop.id, 'resumed', 'Line resumed after ' || v_stop.stop_number || ': ' || v_note, p_actor_user_id);
  perform public.forge_mfg_line_refresh(v_stop.line_id);
end;
$$;

-- Review a resumed stop: root cause and what was learned. An injury needs a linked incident first.
create or replace function public.forge_mfg_review_stop(p_organization_id uuid, p_actor_user_id uuid, p_stop_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stop public.forge_mfg_safety_stops;
  v_cause text := coalesce(p_data->>'root_cause', '');
  v_note text := nullif(btrim(coalesce(p_data->>'review_note', '')), '');
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  select * into v_stop from public.forge_mfg_safety_stops where id = p_stop_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Safety stop not found.' using errcode = 'P0002';
  end if;
  if v_stop.status = 'open' then
    raise exception 'Resume the line before reviewing the stop.' using errcode = '22023';
  end if;
  if v_stop.status = 'reviewed' then
    raise exception 'This stop has been reviewed.' using errcode = '22023';
  end if;
  if v_cause not in ('guarding','procedure','training','maintenance','design','housekeeping','behavior','material','other') then
    raise exception 'Choose the root cause.' using errcode = '22023';
  end if;
  if v_note is null then
    raise exception 'Say what was found.' using errcode = '22023';
  end if;
  if v_stop.injury and v_stop.incident_id is null then
    raise exception 'Link the incident report for the injury first.' using errcode = '22023';
  end if;
  update public.forge_mfg_safety_stops set status = 'reviewed', reviewed_at = now(), reviewed_by = p_actor_user_id, root_cause = v_cause, review_note = v_note, updated_at = now()
  where id = v_stop.id;
  perform public.forge_mfg_log(p_organization_id, v_stop.line_id, 'safety_stop', v_stop.id, 'reviewed', v_stop.stop_number || ' reviewed (' || replace(v_cause, '_', ' ') || '): ' || v_note, p_actor_user_id);
end;
$$;

create or replace function public.forge_mfg_link_incident(p_organization_id uuid, p_actor_user_id uuid, p_stop_id uuid, p_incident_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line uuid;
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  if not exists (select 1 from public.forge_incidents where id = p_incident_id and organization_id = p_organization_id) then
    raise exception 'Incident not found.' using errcode = 'P0002';
  end if;
  update public.forge_mfg_safety_stops set incident_id = p_incident_id, updated_at = now()
  where id = p_stop_id and organization_id = p_organization_id and incident_id is null
  returning line_id into v_line;
  if not found then
    raise exception 'An incident is already linked.' using errcode = '22023';
  end if;
  perform public.forge_mfg_log(p_organization_id, v_line, 'safety_stop', p_stop_id, 'incident_linked', 'Incident linked', p_actor_user_id, jsonb_build_object('incident_id', p_incident_id));
end;
$$;

-- Photos on a stop (paths in the forge-manufacturing bucket, under the company's folder).
create or replace function public.forge_mfg_add_stop_photo(p_organization_id uuid, p_actor_user_id uuid, p_stop_id uuid, p_path text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  if p_path is null or position(p_organization_id::text || '/' in p_path) <> 1 then
    raise exception 'Invalid photo path.' using errcode = '22023';
  end if;
  update public.forge_mfg_safety_stops set photo_paths = array_append(photo_paths, p_path::text), updated_at = now()
  where id = p_stop_id and organization_id = p_organization_id and cardinality(photo_paths) < 10;
  if not found then
    raise exception 'Safety stop not found, or it already has 10 photos.' using errcode = '22023';
  end if;
end;
$$;

create or replace function public.forge_mfg_changeover(p_organization_id uuid, p_actor_user_id uuid, p_line_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line public.forge_mfg_lines;
  v_control text := coalesce(p_data->>'energy_control', '');
  v_procedure uuid := nullif(p_data->>'loto_procedure_id', '')::uuid;
  v_has_loto boolean;
  v_date date := coalesce(nullif(p_data->>'changed_on', '')::date, public.forge_mfg_today(p_organization_id));
  v_number text;
  v_id uuid;
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  select * into v_line from public.forge_mfg_lines where id = p_line_id and organization_id = p_organization_id and status <> 'archived';
  if not found then
    raise exception 'Line not found.' using errcode = 'P0002';
  end if;
  if v_line.status = 'safety_hold' then
    raise exception 'The line is on safety hold: %', coalesce(v_line.hold_reason, '') using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_data->>'to_product', '')), '') is null then
    raise exception 'Say what the line changes over to.' using errcode = '22023';
  end if;
  if v_date > public.forge_mfg_today(p_organization_id) then
    raise exception 'The date can''t be in the future.' using errcode = '22023';
  end if;
  if v_control not in ('loto','minor_servicing','not_needed') then
    raise exception 'Say how hazardous energy was controlled.' using errcode = '22023';
  end if;
  select exists (
    select 1 from public.forge_mfg_line_machines m join public.forge_loto_procedures lp on lp.asset_id = m.asset_id
    where m.line_id = p_line_id and lp.organization_id = p_organization_id and lp.retired_at is null
  ) into v_has_loto;
  if v_control = 'not_needed' and v_has_loto then
    raise exception 'Machines on this line have LOTO procedures: record lockout or the minor servicing exception.' using errcode = '22023';
  end if;
  if v_control = 'loto' then
    if v_procedure is null and v_has_loto then
      raise exception 'Choose the LOTO procedure used.' using errcode = '22023';
    end if;
    if v_procedure is not null and not exists (
      select 1 from public.forge_loto_procedures lp join public.forge_mfg_line_machines m on m.asset_id = lp.asset_id
      where lp.id = v_procedure and m.line_id = p_line_id and lp.organization_id = p_organization_id
    ) then
      raise exception 'That LOTO procedure isn''t for a machine on this line.' using errcode = '22023';
    end if;
  end if;
  if v_control = 'minor_servicing' and length(btrim(coalesce(p_data->>'alternative_protection', ''))) < 5 then
    raise exception 'Describe the alternative protection used for minor servicing (1910.147(a)(2)(ii)).' using errcode = '22023';
  end if;
  if not coalesce((p_data->>'guards_restored')::boolean, false) or not coalesce((p_data->>'tools_removed')::boolean, false) then
    raise exception 'Guards must be back in place and tools removed before the line restarts.' using errcode = '22023';
  end if;
  v_number := public.forge_mfg_next_number(p_organization_id, 'forge_mfg_changeovers', 'changeover_number', 'CO', true);
  insert into public.forge_mfg_changeovers (organization_id, line_id, changeover_number, changed_on, from_product, to_product, energy_control, loto_procedure_id,
    alternative_protection, guards_restored, tools_removed, first_piece_ok, completed_by_user_id, notes)
  values (p_organization_id, p_line_id, v_number, v_date, nullif(btrim(coalesce(p_data->>'from_product', '')), ''), btrim(p_data->>'to_product'), v_control,
    case when v_control = 'loto' then v_procedure end, case when v_control = 'minor_servicing' then btrim(p_data->>'alternative_protection') end,
    true, true, coalesce((p_data->>'first_piece_ok')::boolean, false), p_actor_user_id, nullif(btrim(coalesce(p_data->>'notes', '')), ''))
  returning id into v_id;
  perform public.forge_mfg_log(p_organization_id, p_line_id, 'changeover', v_id, 'changed_over',
    'Changeover ' || v_number || ' to ' || btrim(p_data->>'to_product') || ' (' || replace(v_control, '_', ' ') || ')', p_actor_user_id);
  return v_id;
end;
$$;

-- Link a corrective action to a stop, a hazard or a startup check (once).
create or replace function public.forge_mfg_link_capa(p_organization_id uuid, p_actor_user_id uuid, p_kind text, p_subject_id uuid, p_capa_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line uuid;
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  if not exists (select 1 from public.forge_corrective_actions where id = p_capa_id and organization_id = p_organization_id) then
    raise exception 'Corrective action not found.' using errcode = 'P0002';
  end if;
  if p_kind = 'safety_stop' then
    update public.forge_mfg_safety_stops set capa_id = p_capa_id, updated_at = now()
    where id = p_subject_id and organization_id = p_organization_id and capa_id is null returning line_id into v_line;
  elsif p_kind = 'hazard' then
    update public.forge_mfg_hazards set capa_id = p_capa_id, updated_at = now()
    where id = p_subject_id and organization_id = p_organization_id and capa_id is null and status <> 'closed' returning line_id into v_line;
  elsif p_kind = 'startup_check' then
    update public.forge_mfg_startup_checks set capa_id = p_capa_id
    where id = p_subject_id and organization_id = p_organization_id and capa_id is null and result <> 'pass' returning line_id into v_line;
  else
    raise exception 'Unknown record.' using errcode = '22023';
  end if;
  if not found then
    raise exception 'A corrective action is already linked, or this record doesn''t need one.' using errcode = '22023';
  end if;
  perform public.forge_mfg_log(p_organization_id, v_line, p_kind, p_subject_id, 'capa_linked', 'Corrective action opened', p_actor_user_id, jsonb_build_object('capa_id', p_capa_id));
end;
$$;

create or replace function public.forge_mfg_save_settings(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_mfg_settings := public.forge_mfg_settings_for(p_organization_id);
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  insert into public.forge_mfg_settings (organization_id, require_startup_check, block_untrained_crew, hazard_review_months, stop_review_days, reminder_days, updated_by, updated_at)
  values (p_organization_id,
    coalesce((p_data->>'require_startup_check')::boolean, v.require_startup_check), coalesce((p_data->>'block_untrained_crew')::boolean, v.block_untrained_crew),
    coalesce(nullif(p_data->>'hazard_review_months', '')::integer, v.hazard_review_months), coalesce(nullif(p_data->>'stop_review_days', '')::integer, v.stop_review_days),
    coalesce(nullif(p_data->>'reminder_days', '')::integer, v.reminder_days), p_actor_user_id, now())
  on conflict (organization_id) do update set require_startup_check = excluded.require_startup_check, block_untrained_crew = excluded.block_untrained_crew,
    hazard_review_months = excluded.hazard_review_months, stop_review_days = excluded.stop_review_days, reminder_days = excluded.reminder_days,
    updated_by = excluded.updated_by, updated_at = now();
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

create or replace function public.forge_mfg_workflow_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('forge.mfg_workflow', true), '') <> 'on' and pg_trigger_depth() <= 1 then
    raise exception 'Manufacturing safety records change only through the Manufacturing Safety workflow.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

-- Startup checks, changeovers and activity are kept as recorded. A stop keeps what was reported; only its follow-up
-- moves on. Lines, hazards and stops are never deleted (lines retire, hazards close).
create or replace function public.forge_mfg_record_guard()
returns trigger
language plpgsql
as $$
declare
  v_follow text[] := array['status','resumed_at','resumed_by','resume_note','duration_minutes','reviewed_at','reviewed_by','root_cause','review_note','capa_id','incident_id','photo_paths','updated_at'];
begin
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Manufacturing safety records are kept.' using errcode = '42501';
  end if;
  if tg_table_name in ('forge_mfg_changeovers','forge_mfg_activity') then
    raise exception 'This record can''t be changed.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_mfg_startup_checks' and (to_jsonb(new) - 'capa_id') is distinct from (to_jsonb(old) - 'capa_id') then
    raise exception 'A startup check can''t be changed; record a new one.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_mfg_safety_stops' then
    if (to_jsonb(new) - v_follow) is distinct from (to_jsonb(old) - v_follow) then
      raise exception 'A reported stop can''t be changed.' using errcode = '42501';
    end if;
    if old.status = 'reviewed' and new.status is distinct from old.status then
      raise exception 'A reviewed stop stays reviewed.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.forge_mfg_company_guard()
returns trigger
language plpgsql
as $$
declare
  j jsonb := to_jsonb(new);
  v_org uuid := new.organization_id;
  v_ok boolean := true;
begin
  -- Fields are read through jsonb: not every table has every column.
  if tg_table_name = 'forge_mfg_lines' then
    v_ok := exists (select 1 from public.locations where id = (j->>'location_id')::uuid and organization_id = v_org);
    if v_ok and j->>'department_id' is not null then
      v_ok := exists (select 1 from public.forge_departments where id = (j->>'department_id')::uuid and organization_id = v_org);
    end if;
  else
    v_ok := exists (select 1 from public.forge_mfg_lines where id = (j->>'line_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and j->>'asset_id' is not null then
    v_ok := exists (select 1 from public.forge_assets where id = (j->>'asset_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and j->>'course_id' is not null then
    v_ok := exists (select 1 from public.forge_training_courses where id = (j->>'course_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and j->>'jsa_id' is not null then
    v_ok := exists (select 1 from public.forge_jsas where id = (j->>'jsa_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and j->>'capa_id' is not null then
    v_ok := exists (select 1 from public.forge_corrective_actions where id = (j->>'capa_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and j->>'incident_id' is not null then
    v_ok := exists (select 1 from public.forge_incidents where id = (j->>'incident_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and j->>'loto_procedure_id' is not null then
    v_ok := exists (select 1 from public.forge_loto_procedures where id = (j->>'loto_procedure_id')::uuid and organization_id = v_org);
  end if;
  if not v_ok then
    raise exception 'Linked records must belong to the same company.' using errcode = '42501';
  end if;
  return new;
end;
$$;

do $$
declare
  v_t text;
begin
  foreach v_t in array array['forge_mfg_lines','forge_mfg_line_machines','forge_mfg_line_courses','forge_mfg_line_jsas','forge_mfg_hazards',
    'forge_mfg_startup_checks','forge_mfg_safety_stops','forge_mfg_changeovers','forge_mfg_activity','forge_mfg_settings']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_workflow', v_t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_mfg_workflow_guard()', v_t || '_workflow', v_t);
  end loop;
  foreach v_t in array array['forge_mfg_lines','forge_mfg_hazards','forge_mfg_startup_checks','forge_mfg_safety_stops','forge_mfg_changeovers','forge_mfg_activity']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_record', v_t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.forge_mfg_record_guard()', v_t || '_record', v_t);
  end loop;
  foreach v_t in array array['forge_mfg_lines','forge_mfg_line_machines','forge_mfg_line_courses','forge_mfg_line_jsas','forge_mfg_hazards',
    'forge_mfg_startup_checks','forge_mfg_safety_stops','forge_mfg_changeovers']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_company', v_t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_mfg_company_guard()', v_t || '_company', v_t);
  end loop;
end;
$$;

-- Stop photos.
insert into storage.buckets (id, name, public, file_size_limit)
values ('forge-manufacturing', 'forge-manufacturing', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

do $$
declare
  v_t text;
  v_fn text;
begin
  foreach v_t in array array['forge_mfg_settings','forge_mfg_lines','forge_mfg_line_machines','forge_mfg_line_courses','forge_mfg_line_jsas','forge_mfg_hazards',
    'forge_mfg_startup_checks','forge_mfg_safety_stops','forge_mfg_changeovers','forge_mfg_activity','forge_mfg_notice_log']
  loop
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on public.%I from anon, authenticated', v_t);
    execute format('grant all on public.%I to service_role', v_t);
  end loop;
  foreach v_fn in array array[
    'forge_mfg_settings_for(uuid)',
    'forge_mfg_today(uuid)',
    'forge_mfg_log(uuid, uuid, text, uuid, text, text, uuid, jsonb)',
    'forge_mfg_next_number(uuid, text, text, text, boolean)',
    'forge_mfg_line_refresh(uuid)',
    'forge_mfg_crew_gaps(uuid, uuid, uuid[])',
    'forge_mfg_ensure_templates(uuid, uuid)',
    'forge_mfg_line_save(uuid, uuid, uuid, jsonb)',
    'forge_mfg_line_archive(uuid, uuid, uuid, text)',
    'forge_mfg_hazard_save(uuid, uuid, uuid, jsonb)',
    'forge_mfg_hazard_close(uuid, uuid, uuid, text)',
    'forge_mfg_startup_check(uuid, uuid, uuid, jsonb)',
    'forge_mfg_report_stop(uuid, uuid, uuid, text, jsonb)',
    'forge_mfg_resume_stop(uuid, uuid, uuid, text, boolean)',
    'forge_mfg_review_stop(uuid, uuid, uuid, jsonb)',
    'forge_mfg_link_incident(uuid, uuid, uuid, uuid)',
    'forge_mfg_add_stop_photo(uuid, uuid, uuid, text)',
    'forge_mfg_changeover(uuid, uuid, uuid, jsonb)',
    'forge_mfg_link_capa(uuid, uuid, text, uuid, uuid)',
    'forge_mfg_save_settings(uuid, uuid, jsonb)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_mfg_workflow_guard() from public, anon, authenticated;
revoke all on function public.forge_mfg_record_guard() from public, anon, authenticated;
revoke all on function public.forge_mfg_company_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('manufacturing.view', 'manufacturing_safety', 'View Manufacturing Safety', 'See production lines, hazards, startup checks, safety stops, changeovers and trends.', 'Manufacturing Safety', 'view', true, true, 'location', false, false, true, 'normal', 10),
  ('manufacturing.report', 'manufacturing_safety', 'Report Safety Stops', 'Stop a production line for safety and report why.', 'Manufacturing Safety', 'report', true, true, 'location', false, false, true, 'normal', 20),
  ('manufacturing.operate', 'manufacturing_safety', 'Run Production Lines', 'Record startup checks and changeovers, and resume a line after a stop that doesn''t hold it.', 'Manufacturing Safety', 'operate', true, true, 'location', false, false, true, 'normal', 30),
  ('manufacturing.manage', 'manufacturing_safety', 'Manage Manufacturing Safety', 'Set up lines and their hazards, release held lines, review stops and change the settings.', 'Manufacturing Safety', 'manage', true, true, 'location', true, false, true, 'sensitive', 40)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('read-only', 'manufacturing.view', 'organization'),
  ('standard-user', 'manufacturing.view', 'location'),
  ('standard-user', 'manufacturing.report', 'location'),
  ('supervisor', 'manufacturing.view', 'location'),
  ('supervisor', 'manufacturing.report', 'location'),
  ('supervisor', 'manufacturing.operate', 'location'),
  ('safety-manager', 'manufacturing.view', 'organization'),
  ('safety-manager', 'manufacturing.report', 'organization'),
  ('safety-manager', 'manufacturing.operate', 'organization'),
  ('safety-manager', 'manufacturing.manage', 'organization'),
  ('company-admin', 'manufacturing.view', 'organization'),
  ('company-admin', 'manufacturing.report', 'organization'),
  ('company-admin', 'manufacturing.operate', 'organization'),
  ('company-admin', 'manufacturing.manage', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'manufacturing.view', 'organization'),
  ('employee', 'manufacturing.view', 'location'),
  ('employee', 'manufacturing.report', 'location'),
  ('supervisor', 'manufacturing.view', 'location'),
  ('supervisor', 'manufacturing.report', 'location'),
  ('supervisor', 'manufacturing.operate', 'location'),
  ('location-administrator', 'manufacturing.view', 'location'),
  ('location-administrator', 'manufacturing.report', 'location'),
  ('location-administrator', 'manufacturing.operate', 'location'),
  ('location-administrator', 'manufacturing.manage', 'location'),
  ('company-administrator', 'manufacturing.view', 'organization'),
  ('company-administrator', 'manufacturing.report', 'organization'),
  ('company-administrator', 'manufacturing.operate', 'organization'),
  ('company-administrator', 'manufacturing.manage', 'organization'),
  ('company-owner', 'manufacturing.view', 'organization'),
  ('company-owner', 'manufacturing.report', 'organization'),
  ('company-owner', 'manufacturing.operate', 'organization'),
  ('company-owner', 'manufacturing.manage', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
