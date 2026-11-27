-- Port slice 20: Cranes & Rigging.
--
-- Industrial 1.0's Cranes & Rigging module (industrial_cranes_rigging_records) was a table of titled rows with a free-text
-- status, grouped in the high-risk workspace under "lift plans". There were no crane details, inspections, rigging gear,
-- qualifications, load calculations or approvals. This slice is built from the parity matrix and the standards:
--   OSHA 1910.179(j)        overhead and gantry cranes: frequent (daily to monthly) and periodic (1 to 12 month) inspections;
--                           deficiencies that are a hazard are corrected before the crane is used
--   OSHA 1926.1412          mobile and tower cranes: shift, monthly and annual inspections; a deficiency that is a safety
--                           hazard takes the crane out of service until corrected
--   OSHA 1910.184 / ASME B30.9, B30.26, B30.20
--                           slings, rigging hardware and below-the-hook devices: identified with their rated load, inspected,
--                           and removed from service when damaged; never loaded beyond their rated capacity for the hitch
--   OSHA 1926.1427 / .1425 / .1428
--                           operators certified (mobile and tower) and evaluated by the employer; qualified riggers;
--                           qualified signal persons
--   OSHA 1926.1408          power lines: clearance (20 ft default) or documented encroachment precautions
--
-- A crane is an asset (forge_assets, type 'crane') with a crane profile, like forklifts in slice 19. Rigging gear is its own
-- register (forge_rigging_items) with a tag number and working load limit. Lift plans tie a crane, its crew and its rigging
-- together; the database works out the gross load, % of capacity, whether the lift is critical, and every reason it can't
-- go ahead, and refuses to submit, approve or complete a plan while any reason remains.
--
-- Inspections, defects, rigging status, qualifications, lift plans and their histories change only inside the functions
-- below (they set forge.crane_workflow). A crane with an open critical defect can't be put back in service by any route.

-- ---------------------------------------------------------------------------
-- Feature, menu, asset type
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('cranes_rigging', 'Cranes & Rigging', 'Cranes and hoists, inspections, defects and out of service, rigging gear, operator / rigger / signal person qualifications, and lift plans.', 'Operations', 'module', 'enabled', true, true, true, true, false, 186)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'cranes_rigging'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.cranes', f.id, 'menu', 'Cranes & Rigging', 'Cranes & Rigging', 'Cranes, inspections, rigging gear, qualified crews and lift plans.', '/cranes', 'cranes', 'Equipment & Operations', 186, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "cranes.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'cranes_rigging'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

insert into public.forge_lookup_options (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, 'crane', 'Crane / Hoist', 'Overhead, gantry, jib or monorail crane, hoist, or mobile, crawler or tower crane.', 16, true, true
from public.forge_lookup_definitions d
where d.lookup_key = 'assets.type'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;

-- Asset status history: two new sources.
alter table public.forge_asset_status_history drop constraint if exists forge_asset_status_history_source_check;
alter table public.forge_asset_status_history add constraint forge_asset_status_history_source_check
  check (source in ('record_edit','qr_scan','qr_issue','qr_inspection','inspection','import','forklift_check','forklift_defect','crane_inspection','crane_defect'));

-- ---------------------------------------------------------------------------
-- Settings (one row per company; defaults apply when there is none)
-- ---------------------------------------------------------------------------

create table if not exists public.forge_crane_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  -- 1910.179(j)(1)(ii)(b), 1926.1412(f): periodic / annual inspection at least every 12 months.
  periodic_months integer not null default 12 check (periodic_months between 1 and 12),
  -- 1910.184 / ASME B30.9: periodic inspection of slings and rigging, at least yearly.
  rigging_inspection_months integer not null default 12 check (rigging_inspection_months between 1 and 12),
  -- How long an employer-evaluated (not certified) rigger, signal person or overhead crane operator qualification lasts.
  employer_qualification_months integer not null default 36 check (employer_qualification_months between 12 and 60),
  -- A lift at or above this % of the crane's capacity at the radius is a critical lift.
  critical_lift_percent integer not null default 75 check (critical_lift_percent between 50 and 95),
  -- 1926.1408: minimum clearance from power lines without encroachment precautions.
  power_line_clearance_ft integer not null default 20 check (power_line_clearance_ft between 10 and 50),
  -- Lift plans need a qualified operator, rigger and (when needed) signal person.
  require_qualified_crew boolean not null default true,
  -- A lift plan is completed only after a passing frequent (shift) inspection of the crane that day.
  require_frequent_inspection boolean not null default true,
  -- Whoever planned a standard (not critical) lift may approve it themselves. Critical lifts always need someone else.
  allow_self_approve_standard boolean not null default true,
  -- A critical defect takes the crane out of service.
  critical_defect_out_of_service boolean not null default true,
  -- Reminder window for inspections and qualifications coming due.
  expiry_notice_days integer not null default 30 check (expiry_notice_days between 1 and 120),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create or replace function public.forge_crane_settings_for(p_organization_id uuid)
returns public.forge_crane_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.forge_crane_settings;
begin
  select * into v from public.forge_crane_settings where organization_id = p_organization_id;
  if not found then
    v.organization_id := p_organization_id;
    v.periodic_months := 12;
    v.rigging_inspection_months := 12;
    v.employer_qualification_months := 36;
    v.critical_lift_percent := 75;
    v.power_line_clearance_ft := 20;
    v.require_qualified_crew := true;
    v.require_frequent_inspection := true;
    v.allow_self_approve_standard := true;
    v.critical_defect_out_of_service := true;
    v.expiry_notice_days := 30;
  end if;
  return v;
end;
$$;

-- The company's own calendar day (organizations.timezone), so "today" and "in the past" match what people see.
create or replace function public.forge_crane_today(p_organization_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (now() at time zone coalesce((select nullif(timezone, '') from public.organizations where id = p_organization_id), 'America/Chicago'))::date;
$$;

-- ---------------------------------------------------------------------------
-- Crane types and groups
-- ---------------------------------------------------------------------------

-- overhead: 1910.179 (bridge, gantry, jib, monorail, hoists); mobile: 1910.180 / 1926 Subpart CC; tower.
create or replace function public.forge_crane_group(p_type text)
returns text
language sql
immutable
as $$
  select case
    when p_type in ('overhead_bridge','gantry','semi_gantry','jib','monorail','hoist') then 'overhead'
    when p_type in ('truck_mounted','all_terrain','rough_terrain','crawler','carry_deck','boom_truck','articulating') then 'mobile'
    when p_type = 'tower' then 'tower'
    else 'other'
  end;
$$;

create or replace function public.forge_crane_type_label(p_type text)
returns text
language sql
immutable
as $$
  select case p_type
    when 'overhead_bridge' then 'Overhead bridge crane'
    when 'gantry' then 'Gantry crane'
    when 'semi_gantry' then 'Semi-gantry crane'
    when 'jib' then 'Jib crane'
    when 'monorail' then 'Monorail'
    when 'hoist' then 'Hoist'
    when 'truck_mounted' then 'Truck-mounted crane'
    when 'all_terrain' then 'All-terrain crane'
    when 'rough_terrain' then 'Rough-terrain crane'
    when 'crawler' then 'Crawler crane'
    when 'carry_deck' then 'Carry deck crane'
    when 'boom_truck' then 'Boom truck'
    when 'articulating' then 'Articulating (knuckle boom) crane'
    when 'tower' then 'Tower crane'
    else 'Other crane'
  end;
$$;

-- ---------------------------------------------------------------------------
-- Crane profile (one per asset)
-- ---------------------------------------------------------------------------

create table if not exists public.forge_cranes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  asset_id uuid not null unique references public.forge_assets(id) on delete cascade,
  crane_type text not null check (crane_type in ('overhead_bridge','gantry','semi_gantry','jib','monorail','hoist','truck_mounted','all_terrain','rough_terrain','crawler','carry_deck','boom_truck','articulating','tower','other')),
  rated_capacity_lb integer not null check (rated_capacity_lb between 50 and 4000000),
  span_ft numeric(7,1) check (span_ft between 1 and 1000),
  max_radius_ft numeric(7,1) check (max_radius_ft between 1 and 1000),
  boom_length_ft numeric(7,1) check (boom_length_ft between 1 and 1500),
  lift_height_ft numeric(7,1) check (lift_height_ft between 1 and 2000),
  control_type text check (control_type in ('cab','pendant','radio_remote','other')),
  -- Last load test (1910.179(k), after installation or alteration).
  load_tested_on date,
  -- Last periodic / annual inspection. Entered at setup (from before Forge), then kept by recorded periodic inspections.
  periodic_inspected_on date,
  notes text check (char_length(notes) <= 4000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_cranes_org_idx on public.forge_cranes (organization_id, crane_type);

-- ---------------------------------------------------------------------------
-- Inspection checklists: built-in items (organization_id null) plus a company's own
-- ---------------------------------------------------------------------------

create table if not exists public.forge_crane_inspection_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  item_key text,
  kind text not null check (kind in ('frequent','periodic')),
  label text not null check (char_length(label) between 1 and 300),
  -- null = every crane; otherwise the crane groups the item applies to.
  crane_groups text[],
  critical boolean not null default true,
  allow_na boolean not null default false,
  sort_order integer not null default 100,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (crane_groups is null or (cardinality(crane_groups) > 0 and crane_groups <@ array['overhead','mobile','tower','other']::text[]))
);

create unique index if not exists forge_crane_inspection_items_builtin_idx
  on public.forge_crane_inspection_items (item_key) where organization_id is null;
create index if not exists forge_crane_inspection_items_org_idx
  on public.forge_crane_inspection_items (organization_id, kind, sort_order);

select set_config('forge.crane_seed', 'on', false);

insert into public.forge_crane_inspection_items (organization_id, item_key, kind, label, crane_groups, critical, allow_na, sort_order)
values
  -- Frequent / shift (1910.179(j)(2), 1926.1412(d))
  (null, 'f_controls', 'frequent', 'Operating controls and mechanisms work correctly, are labeled and return to neutral', null, true, false, 10),
  (null, 'f_estop', 'frequent', 'Emergency stop / main disconnect works', null, true, true, 20),
  (null, 'f_limit_switch', 'frequent', 'Upper limit switch / anti-two-block device works (tested without a load)', null, true, false, 30),
  (null, 'f_brakes', 'frequent', 'Hoist, trolley, bridge and swing brakes hold and stop smoothly', null, true, false, 40),
  (null, 'f_hook', 'frequent', 'Hook: no cracks, twist over 10° or throat opening over 15% (or manufacturer limit)', null, true, false, 50),
  (null, 'f_latch', 'frequent', 'Hook safety latch present and closes', null, true, true, 60),
  (null, 'f_rope', 'frequent', 'Hoist rope: no broken wires, kinks, crushing, birdcaging or corrosion; seated on drum and sheaves', null, true, true, 70),
  (null, 'f_chain', 'frequent', 'Load chain (chain hoists): no stretch, gouges, twisted or bent links; lubricated', null, true, true, 80),
  (null, 'f_leaks', 'frequent', 'No air or hydraulic leaks; hydraulic hoses undamaged', null, true, true, 90),
  (null, 'f_capacity_marking', 'frequent', 'Rated capacity marked and legible on the crane / hoist block', null, true, false, 100),
  (null, 'f_warning', 'frequent', 'Warning horn, lights and travel alarm work (if fitted)', null, false, true, 110),
  (null, 'f_area', 'frequent', 'Runway, path and work area clear; no obstructions or people under the load path', null, true, false, 120),
  (null, 'f_runway', 'frequent', 'Runway rails, end stops and bumpers in place', array['overhead'], true, true, 130),
  (null, 'f_pendant', 'frequent', 'Pendant / remote: case, cable and strain relief undamaged; buttons do not stick', array['overhead'], true, true, 140),
  (null, 'f_outriggers', 'frequent', 'Outriggers / stabilizers, pads and mats in good condition; ground firm and level', array['mobile'], true, true, 150),
  (null, 'f_rcl', 'frequent', 'Load moment indicator / rated capacity limiter set for the configuration and working', array['mobile','tower'], true, false, 160),
  (null, 'f_boom_indicator', 'frequent', 'Boom angle / length indicator and level indicator work', array['mobile'], true, true, 170),
  (null, 'f_tires_tracks', 'frequent', 'Tires, tracks and crawler shoes in good condition', array['mobile'], false, true, 180),
  (null, 'f_cab', 'frequent', 'Operator cab: windows clean and undamaged, load chart present, fire extinguisher charged', array['mobile','tower'], false, true, 190),
  (null, 'f_wind', 'frequent', 'Anemometer / wind indicator works; wind within the crane''s limit', array['tower'], true, true, 200),
  -- Periodic / annual (1910.179(j)(2)(iii), 1926.1412(f))
  (null, 'p_structure', 'periodic', 'Structural members: no cracks, corrosion or deformation; welds sound', null, true, false, 310),
  (null, 'p_bolts', 'periodic', 'No loose or missing bolts, rivets or pins', null, true, false, 320),
  (null, 'p_sheaves_drums', 'periodic', 'Sheaves and drums: no cracks or excessive wear; guards in place', null, true, false, 330),
  (null, 'p_bearings', 'periodic', 'Pins, bearings, shafts, gears, rollers and locking devices not worn, cracked or distorted', null, true, false, 340),
  (null, 'p_brake_parts', 'periodic', 'Brake system parts, linings, pawls and ratchets not excessively worn', null, true, false, 350),
  (null, 'p_indicators', 'periodic', 'Load, wind and other indicators accurate over their full range', null, true, true, 360),
  (null, 'p_power', 'periodic', 'Electric, gasoline, diesel or other power plants perform correctly', null, false, false, 370),
  (null, 'p_electrical', 'periodic', 'Electrical: contactors, limit switches, controllers and push buttons not pitted or deteriorated', null, true, false, 380),
  (null, 'p_hook_ndt', 'periodic', 'Hook and hook block inspected for cracks (dye penetrant / magnetic particle where required)', null, true, true, 390),
  (null, 'p_rope_full', 'periodic', 'Hoist rope inspected along its full length, including end connections', null, true, true, 400),
  (null, 'p_runway', 'periodic', 'Runway, rails, rail clips and building supports aligned and secure', array['overhead'], true, true, 410),
  (null, 'p_boom', 'periodic', 'Boom sections, lattice and jib: no bent lacings, cracks or damage', array['mobile','tower'], true, true, 420),
  (null, 'p_counterweight', 'periodic', 'Counterweight secure and as specified', array['mobile','tower'], true, true, 430),
  (null, 'p_outriggers', 'periodic', 'Outrigger beams, jacks and holding valves: no drift, cracks or leaks', array['mobile'], true, true, 440),
  (null, 'p_load_chart', 'periodic', 'Load charts, capacity plates and warning labels present and legible', null, true, false, 450)
on conflict (item_key) where organization_id is null do update
set kind = excluded.kind, label = excluded.label, crane_groups = excluded.crane_groups, critical = excluded.critical,
    allow_na = excluded.allow_na, sort_order = excluded.sort_order;

select set_config('forge.crane_seed', 'off', false);

-- ---------------------------------------------------------------------------
-- Crane inspections (append-only) and defects
-- ---------------------------------------------------------------------------

create table if not exists public.forge_crane_inspections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  crane_id uuid not null references public.forge_cranes(id) on delete cascade,
  asset_id uuid not null references public.forge_assets(id) on delete cascade,
  location_id uuid references public.locations(id) on delete set null,
  kind text not null check (kind in ('frequent','periodic')),
  -- The day the inspection was done. A periodic inspection may be entered from a third-party report afterwards.
  inspected_on date not null,
  inspector_personnel_id uuid references public.forge_personnel(id) on delete set null,
  inspector_name text not null check (char_length(inspector_name) between 1 and 200),
  inspector_company text check (char_length(inspector_company) <= 200),
  certificate_number text check (char_length(certificate_number) <= 100),
  performed_by_user_id uuid references auth.users(id) on delete set null,
  performed_at timestamptz not null default clock_timestamp(),
  result text not null check (result in ('pass','fail')),
  -- [{item_id, label, critical, answer: ok|defect|na, note}]
  answers jsonb not null,
  notes text check (char_length(notes) <= 4000),
  took_out_of_service boolean not null default false,
  source text not null default 'app' check (source in ('app','qr_scan')),
  qr_code_id uuid references public.forge_qr_codes(id) on delete set null
);

create index if not exists forge_crane_inspections_crane_idx on public.forge_crane_inspections (organization_id, crane_id, inspected_on desc, performed_at desc);

create table if not exists public.forge_crane_defects (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  crane_id uuid not null references public.forge_cranes(id) on delete cascade,
  inspection_id uuid references public.forge_crane_inspections(id) on delete set null,
  inspection_item_id uuid references public.forge_crane_inspection_items(id) on delete set null,
  item_label text not null check (char_length(item_label) between 1 and 300),
  description text not null check (char_length(description) between 1 and 4000),
  critical boolean not null default true,
  status text not null default 'open' check (status in ('open','repaired','not_a_defect')),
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

create index if not exists forge_crane_defects_open_idx on public.forge_crane_defects (organization_id, crane_id) where status = 'open';

-- ---------------------------------------------------------------------------
-- Rigging gear register and inspections
-- ---------------------------------------------------------------------------

create or replace function public.forge_rigging_category(p_type text)
returns text
language sql
immutable
as $$
  select case
    when p_type in ('wire_rope_sling','chain_sling','web_sling','round_sling','mesh_sling') then 'sling'
    when p_type in ('spreader_beam','lifting_beam','plate_clamp','vacuum_lifter','magnet','below_hook_other') then 'below_hook'
    else 'hardware'
  end;
$$;

create table if not exists public.forge_rigging_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid references public.locations(id) on delete set null,
  tag_number text not null check (char_length(tag_number) between 1 and 60),
  item_type text not null check (item_type in (
    'wire_rope_sling','chain_sling','web_sling','round_sling','mesh_sling',
    'shackle','hook','eye_bolt','hoist_ring','master_link','turnbuckle','wire_rope_clip','swivel','hardware_other',
    'spreader_beam','lifting_beam','plate_clamp','vacuum_lifter','magnet','below_hook_other')),
  category text not null check (category in ('sling','hardware','below_hook')),
  description text check (char_length(description) <= 500),
  -- Rated load / working load limit in a vertical hitch (slings) or as marked (hardware, below-the-hook).
  wll_lb integer not null check (wll_lb between 1 and 4000000),
  length_ft numeric(7,2) check (length_ft between 0.1 and 2000),
  size text check (char_length(size) <= 60),
  grade text check (char_length(grade) <= 60),
  manufacturer text check (char_length(manufacturer) <= 200),
  serial_number text check (char_length(serial_number) <= 100),
  in_service_on date,
  status text not null default 'in_service' check (status in ('in_service','removed','destroyed')),
  status_reason text check (char_length(status_reason) <= 1000),
  status_changed_at timestamptz,
  status_changed_by uuid references auth.users(id) on delete set null,
  -- Last periodic inspection. Entered at setup (from before Forge), then kept by recorded inspections.
  last_inspected_on date,
  notes text check (char_length(notes) <= 4000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (category = public.forge_rigging_category(item_type))
);

create unique index if not exists forge_rigging_items_tag_idx on public.forge_rigging_items (organization_id, lower(tag_number));
create index if not exists forge_rigging_items_status_idx on public.forge_rigging_items (organization_id, status, location_id);

create table if not exists public.forge_rigging_inspections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rigging_item_id uuid not null references public.forge_rigging_items(id) on delete cascade,
  location_id uuid references public.locations(id) on delete set null,
  inspected_on date not null,
  inspector_personnel_id uuid references public.forge_personnel(id) on delete set null,
  inspector_name text not null check (char_length(inspector_name) between 1 and 200),
  result text not null check (result in ('pass','fail')),
  -- Removal criteria found (keys from forgeCraneRules.REMOVAL_CRITERIA).
  findings text[] not null default '{}',
  notes text check (char_length(notes) <= 4000),
  removed_from_service boolean not null default false,
  returned_to_service boolean not null default false,
  performed_by_user_id uuid references auth.users(id) on delete set null,
  performed_at timestamptz not null default clock_timestamp()
);

create index if not exists forge_rigging_inspections_item_idx on public.forge_rigging_inspections (organization_id, rigging_item_id, inspected_on desc, performed_at desc);

-- ---------------------------------------------------------------------------
-- Crew qualifications: crane operator, rigger, signal person (one row per person per role)
-- ---------------------------------------------------------------------------

create table if not exists public.forge_crane_qualifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  role text not null check (role in ('operator','rigger','signal_person')),
  status text not null default 'active' check (status in ('active','suspended','revoked')),
  -- Operators: the crane types they may operate.
  crane_types text[],
  -- certification = accredited third party (NCCCO, NCCER, CIC, OECP ...); employer = qualified by the employer's evaluation.
  basis text not null check (basis in ('certification','employer')),
  certifying_body text check (char_length(certifying_body) <= 200),
  certificate_number text check (char_length(certificate_number) <= 100),
  issued_on date,
  evaluated_on date,
  evaluator_name text check (char_length(evaluator_name) <= 200),
  evaluator_personnel_id uuid references public.forge_personnel(id) on delete set null,
  expires_on date not null,
  notes text check (char_length(notes) <= 4000),
  restrictions text check (char_length(restrictions) <= 1000),
  qualified_by uuid references auth.users(id) on delete set null,
  qualified_at timestamptz not null default now(),
  suspended_at timestamptz,
  suspended_by uuid references auth.users(id) on delete set null,
  suspend_reason text,
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null,
  revoke_reason text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, personnel_id, role),
  check ((role = 'operator') = (crane_types is not null and cardinality(crane_types) > 0)),
  check (crane_types is null or crane_types <@ array['overhead_bridge','gantry','semi_gantry','jib','monorail','hoist','truck_mounted','all_terrain','rough_terrain','crawler','carry_deck','boom_truck','articulating','tower','other']::text[])
);

create index if not exists forge_crane_qualifications_expiry_idx on public.forge_crane_qualifications (organization_id, expires_on);

-- ---------------------------------------------------------------------------
-- Lift plans and their rigging
-- ---------------------------------------------------------------------------

create table if not exists public.forge_lift_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_number text not null,
  status text not null default 'draft' check (status in ('draft','submitted','approved','completed','canceled')),
  crane_id uuid references public.forge_cranes(id) on delete set null,
  location_id uuid references public.locations(id) on delete set null,
  title text not null check (char_length(title) between 1 and 300),
  lift_date date,
  load_description text check (char_length(load_description) <= 2000),
  load_weight_lb numeric(12,1) check (load_weight_lb > 0),
  weight_source text check (weight_source in ('manufacturer','scale','drawing','calculated','estimate')),
  -- Slings, hardware and below-the-hook devices.
  rigging_weight_lb numeric(12,1) check (rigging_weight_lb >= 0),
  -- Hook block, headache ball, stowed jib and other deductions from the load chart.
  deductions_lb numeric(12,1) check (deductions_lb >= 0),
  radius_ft numeric(7,1) check (radius_ft > 0),
  boom_length_ft numeric(7,1) check (boom_length_ft > 0),
  -- From the crane's load chart for this configuration and radius.
  capacity_at_radius_lb numeric(12,1) check (capacity_at_radius_lb > 0),
  crane_configuration text check (char_length(crane_configuration) <= 1000),
  ground_conditions text check (char_length(ground_conditions) <= 1000),
  wind_limit_mph integer check (wind_limit_mph between 1 and 100),
  exclusion_zone text check (char_length(exclusion_zone) <= 1000),
  communication text check (communication in ('radio','hand_signals','voice','other')),
  steps text check (char_length(steps) <= 8000),
  hazards text check (char_length(hazards) <= 4000),
  -- Critical lift triggers.
  multi_crane boolean not null default false,
  personnel_lift boolean not null default false,
  over_occupied boolean not null default false,
  blind_lift boolean not null default false,
  power_line_distance_ft numeric(7,1) check (power_line_distance_ft >= 0),
  power_line_measures text check (char_length(power_line_measures) <= 2000),
  other_critical_reason text check (char_length(other_critical_reason) <= 500),
  -- Crew.
  operator_personnel_id uuid references public.forge_personnel(id) on delete set null,
  rigger_personnel_id uuid references public.forge_personnel(id) on delete set null,
  signal_personnel_id uuid references public.forge_personnel(id) on delete set null,
  director_personnel_id uuid references public.forge_personnel(id) on delete set null,
  -- Worked out when submitted (and again when approved).
  gross_load_lb numeric(12,1),
  percent_capacity numeric(6,1),
  category text check (category in ('standard','critical')),
  critical_reasons text[] not null default '{}',
  planned_by uuid references auth.users(id) on delete set null,
  submitted_by uuid references auth.users(id) on delete set null,
  submitted_at timestamptz,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  returned_by uuid references auth.users(id) on delete set null,
  returned_at timestamptz,
  return_reason text,
  completed_by uuid references auth.users(id) on delete set null,
  completed_at timestamptz,
  completion_notes text check (char_length(completion_notes) <= 4000),
  canceled_by uuid references auth.users(id) on delete set null,
  canceled_at timestamptz,
  cancel_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, plan_number)
);

create index if not exists forge_lift_plans_status_idx on public.forge_lift_plans (organization_id, status, lift_date);
create index if not exists forge_lift_plans_crane_idx on public.forge_lift_plans (crane_id, lift_date desc);

create table if not exists public.forge_lift_plan_rigging (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lift_plan_id uuid not null references public.forge_lift_plans(id) on delete cascade,
  rigging_item_id uuid not null references public.forge_rigging_items(id) on delete cascade,
  -- Slings: vertical, choker or basket. Hardware and below-the-hook: none.
  hitch text not null default 'none' check (hitch in ('vertical','choker','basket','none')),
  -- Angle of the sling leg from horizontal (90 = straight up).
  sling_angle_deg integer check (sling_angle_deg between 1 and 90),
  -- leg = carries its share of the load across the sling legs; full = carries the whole load (master link, top shackle, spreader).
  share text not null default 'leg' check (share in ('leg','full')),
  sort_order integer not null default 0,
  unique (lift_plan_id, rigging_item_id)
);

-- ---------------------------------------------------------------------------
-- Incident links, activity, notice log
-- ---------------------------------------------------------------------------

create table if not exists public.forge_crane_incident_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  incident_id uuid not null references public.forge_incidents(id) on delete cascade,
  crane_id uuid references public.forge_cranes(id) on delete cascade,
  rigging_item_id uuid references public.forge_rigging_items(id) on delete cascade,
  lift_plan_id uuid references public.forge_lift_plans(id) on delete cascade,
  qualification_id uuid references public.forge_crane_qualifications(id) on delete cascade,
  note text check (char_length(note) <= 1000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (num_nonnulls(crane_id, rigging_item_id, lift_plan_id, qualification_id) = 1)
);

create unique index if not exists forge_crane_incident_links_unique_idx
  on public.forge_crane_incident_links (incident_id, coalesce(crane_id, rigging_item_id, lift_plan_id, qualification_id));

create table if not exists public.forge_crane_activity (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  crane_id uuid references public.forge_cranes(id) on delete cascade,
  rigging_item_id uuid references public.forge_rigging_items(id) on delete cascade,
  qualification_id uuid references public.forge_crane_qualifications(id) on delete cascade,
  lift_plan_id uuid references public.forge_lift_plans(id) on delete cascade,
  action text not null,
  message text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_name text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists forge_crane_activity_crane_idx on public.forge_crane_activity (crane_id, created_at desc);
create index if not exists forge_crane_activity_rigging_idx on public.forge_crane_activity (rigging_item_id, created_at desc);
create index if not exists forge_crane_activity_qual_idx on public.forge_crane_activity (qualification_id, created_at desc);
create index if not exists forge_crane_activity_plan_idx on public.forge_crane_activity (lift_plan_id, created_at desc);

create table if not exists public.forge_crane_notice_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  subject_kind text not null check (subject_kind in ('crane_periodic','rigging_inspection','qualification')),
  subject_id uuid not null,
  kind text not null check (kind in ('expiring','expired')),
  due_on date not null,
  sent_at timestamptz not null default now(),
  unique (subject_kind, subject_id, kind, due_on)
);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.forge_crane_log(
  p_organization_id uuid, p_crane_id uuid, p_rigging_item_id uuid, p_qualification_id uuid, p_lift_plan_id uuid,
  p_action text, p_message text, p_actor_user_id uuid, p_actor_name text default null, p_metadata jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_crane_activity (organization_id, crane_id, rigging_item_id, qualification_id, lift_plan_id, action, message, actor_user_id, actor_name, metadata)
  values (p_organization_id, p_crane_id, p_rigging_item_id, p_qualification_id, p_lift_plan_id, p_action, p_message, p_actor_user_id, p_actor_name, coalesce(p_metadata, '{}'::jsonb));
$$;

create or replace function public.forge_crane_role_label(p_role text)
returns text
language sql
immutable
as $$
  select case p_role when 'operator' then 'crane operator' when 'rigger' then 'rigger' when 'signal_person' then 'signal person' else p_role end;
$$;

-- Why a person can't act in this role (for this crane type) on p_on; null when they can.
-- Mirrors forgeCraneRules.qualificationStanding.
create or replace function public.forge_crane_qualification_problem(p_organization_id uuid, p_personnel_id uuid, p_role text, p_crane_type text default null, p_on date default null)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_q public.forge_crane_qualifications;
  v_name text;
  v_on date := coalesce(p_on, public.forge_crane_today(p_organization_id));
begin
  select btrim(first_name || ' ' || last_name) into v_name from public.forge_personnel where id = p_personnel_id and organization_id = p_organization_id;
  if v_name is null then
    return 'That person is not in this company.';
  end if;
  select * into v_q from public.forge_crane_qualifications where organization_id = p_organization_id and personnel_id = p_personnel_id and role = p_role;
  if not found then
    return v_name || ' is not a qualified ' || public.forge_crane_role_label(p_role) || '.';
  end if;
  if v_q.status = 'revoked' then
    return v_name || '''s ' || public.forge_crane_role_label(p_role) || ' qualification was revoked.';
  end if;
  if v_q.status = 'suspended' then
    return v_name || '''s ' || public.forge_crane_role_label(p_role) || ' qualification is suspended.';
  end if;
  if v_q.expires_on < v_on then
    return v_name || '''s ' || public.forge_crane_role_label(p_role) || ' qualification expire' || case when v_q.expires_on < public.forge_crane_today(p_organization_id) then 'd' else 's' end
      || ' on ' || to_char(v_q.expires_on, 'FMMonth FMDD, YYYY') || '.';
  end if;
  if p_role = 'operator' and p_crane_type is not null and not (p_crane_type = any (v_q.crane_types)) then
    return v_name || ' is not qualified to operate a ' || lower(public.forge_crane_type_label(p_crane_type)) || '.';
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cranes
-- ---------------------------------------------------------------------------

-- Create a crane: a new asset with its profile, or a profile on an existing asset (p_data.asset_id).
create or replace function public.forge_crane_create(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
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
  if v_asset_id is not null then
    select * into v_asset from public.forge_assets where id = v_asset_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'That equipment record was not found.' using errcode = 'P0002';
    end if;
    if v_asset.retired_at is not null or v_asset.status = 'retired' then
      raise exception 'Retired equipment can''t be made a crane.' using errcode = '22023';
    end if;
    if exists (select 1 from public.forge_cranes where asset_id = v_asset_id) then
      raise exception 'That equipment is already a crane.' using errcode = '23505';
    end if;
    if exists (select 1 from public.forge_forklifts where asset_id = v_asset_id) then
      raise exception 'That equipment is a forklift.' using errcode = '22023';
    end if;
    update public.forge_assets set asset_type = 'crane', updated_at = now(), updated_by = p_actor_user_id where id = v_asset_id;
  else
    if v_name is null then
      raise exception 'Give the crane a name or unit number.' using errcode = '22023';
    end if;
    if v_location is null or not exists (select 1 from public.locations where id = v_location and organization_id = p_organization_id) then
      raise exception 'Choose the crane''s location.' using errcode = '22023';
    end if;
    insert into public.forge_assets (
      organization_id, asset_number, asset_type, name, description, status, condition, criticality,
      manufacturer, model, serial_number, location_id, in_service_date, created_by, updated_by
    )
    values (
      p_organization_id, public.next_forge_asset_number(p_organization_id), 'crane', v_name, nullif(p_data->>'description', ''),
      'active', 'good', 'critical',
      nullif(p_data->>'manufacturer', ''), nullif(p_data->>'model', ''), nullif(p_data->>'serial_number', ''),
      v_location, nullif(p_data->>'in_service_date', '')::date, p_actor_user_id, p_actor_user_id
    )
    returning id into v_asset_id;
  end if;

  if nullif(p_data->>'periodic_inspected_on', '')::date > public.forge_crane_today(p_organization_id) or nullif(p_data->>'load_tested_on', '')::date > public.forge_crane_today(p_organization_id) then
    raise exception 'Inspection and load test dates can''t be in the future.' using errcode = '22023';
  end if;

  insert into public.forge_cranes (
    organization_id, asset_id, crane_type, rated_capacity_lb, span_ft, max_radius_ft, boom_length_ft, lift_height_ft, control_type,
    load_tested_on, periodic_inspected_on, notes, created_by, updated_by
  )
  values (
    p_organization_id, v_asset_id, p_data->>'crane_type', nullif(p_data->>'rated_capacity_lb', '')::integer,
    nullif(p_data->>'span_ft', '')::numeric, nullif(p_data->>'max_radius_ft', '')::numeric, nullif(p_data->>'boom_length_ft', '')::numeric,
    nullif(p_data->>'lift_height_ft', '')::numeric, nullif(p_data->>'control_type', ''),
    nullif(p_data->>'load_tested_on', '')::date, nullif(p_data->>'periodic_inspected_on', '')::date,
    nullif(p_data->>'notes', ''), p_actor_user_id, p_actor_user_id
  )
  returning id into v_id;

  insert into public.forge_asset_activity (organization_id, asset_id, activity_type, message, actor_user_id)
  values (p_organization_id, v_asset_id, 'crane_profile', 'Set up as a crane', p_actor_user_id);
  perform public.forge_crane_log(p_organization_id, v_id, null, null, null, 'created', 'Crane added', p_actor_user_id);

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Crane inspections
-- ---------------------------------------------------------------------------

-- Record a frequent (shift) or periodic (annual) inspection. p_answers: [{item_id, answer: ok|defect|na, note}]; every
-- item of that kind that applies to the crane's group must be answered once. Each defect opens a defect row; a critical
-- one takes the crane out of service when settings say so. A periodic inspection updates the crane's periodic date.
-- Returns {inspection_id, result, out_of_service, defects}.
create or replace function public.forge_crane_record_inspection(
  p_organization_id uuid,
  p_crane_id uuid,
  p_kind text,
  p_actor_user_id uuid,
  p_inspector_personnel_id uuid,
  p_inspector_name text,
  p_inspected_on date,
  p_answers jsonb,
  p_notes text default null,
  p_inspector_company text default null,
  p_certificate_number text default null,
  p_source text default 'app',
  p_qr_code_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_crane public.forge_cranes;
  v_asset public.forge_assets;
  v_settings public.forge_crane_settings := public.forge_crane_settings_for(p_organization_id);
  v_group text;
  v_inspector text := nullif(btrim(coalesce(p_inspector_name, '')), '');
  v_on date := coalesce(p_inspected_on, public.forge_crane_today(p_organization_id));
  v_item record;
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
  perform set_config('forge.crane_workflow', 'on', true);

  if p_kind not in ('frequent','periodic') then
    raise exception 'Choose a frequent or periodic inspection.' using errcode = '22023';
  end if;
  select * into v_crane from public.forge_cranes where id = p_crane_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Crane not found.' using errcode = 'P0002';
  end if;
  v_group := public.forge_crane_group(v_crane.crane_type);
  select * into v_asset from public.forge_assets where id = v_crane.asset_id for update;
  if v_asset.retired_at is not null or v_asset.status = 'retired' then
    raise exception 'This crane is retired.' using errcode = '22023';
  end if;
  if p_kind = 'frequent' and v_asset.status = 'out_of_service' then
    raise exception 'This crane is out of service. Do not use it until it is returned to service.' using errcode = '22023';
  end if;

  if p_kind = 'frequent' then
    if p_inspector_personnel_id is null then
      raise exception 'Name the person doing the inspection.' using errcode = '22023';
    end if;
    v_on := public.forge_crane_today(p_organization_id);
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
  if v_on > public.forge_crane_today(p_organization_id) then
    raise exception 'The inspection date can''t be in the future.' using errcode = '22023';
  end if;
  if p_kind = 'periodic' and v_on < public.forge_crane_today(p_organization_id) - 90 then
    raise exception 'Periodic inspections can be entered up to 90 days after they were done.' using errcode = '22023';
  end if;

  if p_answers is null or jsonb_typeof(p_answers) <> 'array' then
    raise exception 'Answer the checklist.' using errcode = '22023';
  end if;

  for v_item in
    select i.*
    from public.forge_crane_inspection_items i
    where (i.organization_id is null or i.organization_id = p_organization_id)
      and i.archived_at is null
      and i.kind = p_kind
      and (i.crane_groups is null or v_group = any (i.crane_groups))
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

    v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
      'item_id', v_item.id, 'label', v_item.label, 'critical', v_item.critical, 'answer', v_value, 'note', v_note
    ));
    if v_value = 'defect' then
      v_result := 'fail';
      v_defects := v_defects || jsonb_build_array(jsonb_build_object('item_id', v_item.id, 'label', v_item.label, 'critical', v_item.critical, 'note', v_note));
      if v_item.critical then
        v_critical_labels := v_critical_labels || v_item.label;
      end if;
    end if;
  end loop;

  if exists (
    select 1 from jsonb_array_elements(p_answers) a
    where not exists (select 1 from jsonb_array_elements(v_snapshot) s where s->>'item_id' = a->>'item_id')
  ) then
    raise exception 'The checklist changed. Reload the page and answer it again.' using errcode = '22023';
  end if;

  v_oos := cardinality(v_critical_labels) > 0 and v_settings.critical_defect_out_of_service and v_asset.status <> 'out_of_service';

  insert into public.forge_crane_inspections (
    organization_id, crane_id, asset_id, location_id, kind, inspected_on, inspector_personnel_id, inspector_name, inspector_company,
    certificate_number, performed_by_user_id, result, answers, notes, took_out_of_service, source, qr_code_id
  )
  values (
    p_organization_id, v_crane.id, v_crane.asset_id, v_asset.location_id, p_kind, v_on, p_inspector_personnel_id, left(v_inspector, 200),
    nullif(btrim(coalesce(p_inspector_company, '')), ''), nullif(btrim(coalesce(p_certificate_number, '')), ''), p_actor_user_id,
    v_result, v_snapshot, nullif(btrim(coalesce(p_notes, '')), ''), v_oos,
    case when p_source = 'qr_scan' then 'qr_scan' else 'app' end, p_qr_code_id
  )
  returning id into v_id;

  insert into public.forge_crane_defects (
    organization_id, crane_id, inspection_id, inspection_item_id, item_label, description, critical,
    reported_by_user_id, reported_by_personnel_id, reported_by_name
  )
  select p_organization_id, v_crane.id, v_id, (d->>'item_id')::uuid, d->>'label', d->>'note', (d->>'critical')::boolean,
    p_actor_user_id, p_inspector_personnel_id, v_inspector
  from jsonb_array_elements(v_defects) d;

  if p_kind = 'periodic' and (v_crane.periodic_inspected_on is null or v_on > v_crane.periodic_inspected_on) then
    update public.forge_cranes set periodic_inspected_on = v_on, updated_at = now() where id = v_crane.id;
  end if;

  if v_oos then
    perform public.forge_set_asset_service_status(
      p_organization_id, v_crane.asset_id, 'out_of_service',
      case when p_kind = 'periodic' then 'Periodic inspection failed: ' else 'Shift inspection failed: ' end || array_to_string(v_critical_labels, '; '), null,
      'crane_inspection', p_qr_code_id, p_actor_user_id, p_inspector_personnel_id, v_inspector, 'crane_inspection', v_id
    );
  end if;

  perform public.forge_crane_log(
    p_organization_id, v_crane.id, null, null, null, 'inspection',
    case when p_kind = 'periodic' then 'Periodic inspection ' else 'Shift inspection ' end ||
    case when v_result = 'pass' then 'passed'
         when v_oos then 'failed; taken out of service'
         when cardinality(v_critical_labels) > 0 then 'failed'
         else 'found ' || jsonb_array_length(v_defects) || ' non-critical defect(s)' end,
    p_actor_user_id, v_inspector, jsonb_build_object('inspection_id', v_id, 'kind', p_kind)
  );

  return jsonb_build_object('inspection_id', v_id, 'result', v_result, 'out_of_service', v_oos, 'defects', jsonb_array_length(v_defects));
end;
$$;

-- ---------------------------------------------------------------------------
-- Crane defects and service status
-- ---------------------------------------------------------------------------

create or replace function public.forge_crane_report_defect(
  p_organization_id uuid,
  p_crane_id uuid,
  p_actor_user_id uuid,
  p_actor_personnel_id uuid,
  p_actor_name text,
  p_label text,
  p_description text,
  p_critical boolean
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_crane public.forge_cranes;
  v_asset public.forge_assets;
  v_id uuid;
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_description text := nullif(btrim(coalesce(p_description, '')), '');
begin
  perform set_config('forge.crane_workflow', 'on', true);

  select * into v_crane from public.forge_cranes where id = p_crane_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Crane not found.' using errcode = 'P0002';
  end if;
  select * into v_asset from public.forge_assets where id = v_crane.asset_id for update;
  if v_asset.retired_at is not null or v_asset.status = 'retired' then
    raise exception 'This crane is retired.' using errcode = '22023';
  end if;
  if v_label is null then
    raise exception 'Say what is wrong (for example "Upper limit switch").' using errcode = '22023';
  end if;
  if v_description is null then
    raise exception 'Describe the defect.' using errcode = '22023';
  end if;

  insert into public.forge_crane_defects (
    organization_id, crane_id, item_label, description, critical, reported_by_user_id, reported_by_personnel_id, reported_by_name
  )
  values (p_organization_id, v_crane.id, left(v_label, 300), left(v_description, 4000), coalesce(p_critical, true), p_actor_user_id, p_actor_personnel_id, p_actor_name)
  returning id into v_id;

  if coalesce(p_critical, true) and (public.forge_crane_settings_for(p_organization_id)).critical_defect_out_of_service and v_asset.status <> 'out_of_service' then
    perform public.forge_set_asset_service_status(
      p_organization_id, v_crane.asset_id, 'out_of_service', 'Defect reported: ' || v_label, v_description,
      'crane_defect', null, p_actor_user_id, p_actor_personnel_id, p_actor_name, 'crane_defect', v_id
    );
  end if;

  perform public.forge_crane_log(p_organization_id, v_crane.id, null, null, null, 'defect',
    case when coalesce(p_critical, true) then 'Critical defect reported: ' else 'Defect reported: ' end || v_label,
    p_actor_user_id, p_actor_name, jsonb_build_object('defect_id', v_id));

  return v_id;
end;
$$;

create or replace function public.forge_crane_resolve_defect(
  p_organization_id uuid,
  p_defect_id uuid,
  p_actor_user_id uuid,
  p_status text,
  p_note text,
  p_record_repair boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_defect public.forge_crane_defects;
  v_crane public.forge_cranes;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_maintenance uuid;
begin
  perform set_config('forge.crane_workflow', 'on', true);

  select * into v_defect from public.forge_crane_defects where id = p_defect_id and organization_id = p_organization_id for update;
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

  select * into v_crane from public.forge_cranes where id = v_defect.crane_id;

  if p_status = 'repaired' and p_record_repair then
    insert into public.forge_asset_maintenance (organization_id, asset_id, maintenance_type, status, performed_on, description, findings, corrective_action, created_by, updated_by)
    values (p_organization_id, v_crane.asset_id, 'corrective', 'completed', public.forge_crane_today(p_organization_id), 'Crane defect: ' || v_defect.item_label, v_defect.description, v_note, p_actor_user_id, p_actor_user_id)
    returning id into v_maintenance;
  end if;

  update public.forge_crane_defects
  set status = p_status, resolved_by = p_actor_user_id, resolved_at = clock_timestamp(), resolution_note = left(v_note, 4000), maintenance_id = v_maintenance
  where id = v_defect.id;

  perform public.forge_crane_log(p_organization_id, v_defect.crane_id, null, null, null, 'defect_closed',
    case when p_status = 'repaired' then 'Defect repaired: ' else 'Not a defect: ' end || v_defect.item_label,
    p_actor_user_id, null, jsonb_build_object('defect_id', v_defect.id));
end;
$$;

create or replace function public.forge_crane_return_to_service(p_organization_id uuid, p_crane_id uuid, p_actor_user_id uuid, p_notes text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_crane public.forge_cranes;
begin
  select * into v_crane from public.forge_cranes where id = p_crane_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Crane not found.' using errcode = 'P0002';
  end if;
  if (select status from public.forge_assets where id = v_crane.asset_id) <> 'out_of_service' then
    raise exception 'This crane is not out of service.' using errcode = '22023';
  end if;
  perform public.forge_set_asset_service_status(
    p_organization_id, v_crane.asset_id, 'active', 'Returned to service', nullif(btrim(coalesce(p_notes, '')), ''),
    'crane_defect', null, p_actor_user_id, null, null, null, null
  );
  perform public.forge_crane_log(p_organization_id, v_crane.id, null, null, null, 'returned', 'Returned to service', p_actor_user_id);
end;
$$;

create or replace function public.forge_crane_take_out_of_service(p_organization_id uuid, p_crane_id uuid, p_actor_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_crane public.forge_cranes;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_reason is null then
    raise exception 'Say why the crane is out of service.' using errcode = '22023';
  end if;
  select * into v_crane from public.forge_cranes where id = p_crane_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Crane not found.' using errcode = 'P0002';
  end if;
  if (select status from public.forge_assets where id = v_crane.asset_id) <> 'active' then
    raise exception 'Only a crane in service can be taken out of service.' using errcode = '22023';
  end if;
  perform public.forge_set_asset_service_status(
    p_organization_id, v_crane.asset_id, 'out_of_service', left(v_reason, 500), null,
    'crane_defect', null, p_actor_user_id, null, null, null, null
  );
  perform public.forge_crane_log(p_organization_id, v_crane.id, null, null, null, 'out_of_service', 'Taken out of service: ' || v_reason, p_actor_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Rigging gear
-- ---------------------------------------------------------------------------

-- Record a periodic inspection of a rigging item. A fail removes it from service. A pass on a removed item returns it to
-- service only when p_return_to_service is set (after repair and proof test by the manufacturer or a qualified person).
create or replace function public.forge_rigging_record_inspection(
  p_organization_id uuid,
  p_rigging_item_id uuid,
  p_actor_user_id uuid,
  p_inspector_personnel_id uuid,
  p_inspector_name text,
  p_inspected_on date,
  p_result text,
  p_findings text[],
  p_notes text default null,
  p_return_to_service boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.forge_rigging_items;
  v_inspector text := nullif(btrim(coalesce(p_inspector_name, '')), '');
  v_on date := coalesce(p_inspected_on, public.forge_crane_today(p_organization_id));
  v_findings text[];
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_remove boolean := false;
  v_return boolean := false;
  v_id uuid;
begin
  perform set_config('forge.crane_workflow', 'on', true);

  select * into v_item from public.forge_rigging_items where id = p_rigging_item_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Rigging item not found.' using errcode = 'P0002';
  end if;
  if v_item.status = 'destroyed' then
    raise exception 'This rigging item was destroyed.' using errcode = '22023';
  end if;
  if p_result not in ('pass','fail') then
    raise exception 'Record the inspection as pass or fail.' using errcode = '22023';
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
  if v_on > public.forge_crane_today(p_organization_id) then
    raise exception 'The inspection date can''t be in the future.' using errcode = '22023';
  end if;
  if v_on < public.forge_crane_today(p_organization_id) - 90 then
    raise exception 'Inspections can be entered up to 90 days after they were done.' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct f order by f), '{}') into v_findings
  from unnest(coalesce(p_findings, '{}')) f where nullif(btrim(f), '') is not null;
  if exists (select 1 from unnest(v_findings) f where char_length(f) > 60) then
    raise exception 'Unknown finding.' using errcode = '22023';
  end if;

  if p_result = 'fail' then
    if cardinality(v_findings) = 0 and v_notes is null then
      raise exception 'Say what failed.' using errcode = '22023';
    end if;
    if p_return_to_service then
      raise exception 'A failed item can''t be returned to service.' using errcode = '22023';
    end if;
    v_remove := v_item.status = 'in_service';
  else
    if cardinality(v_findings) > 0 then
      raise exception 'An item with removal findings fails the inspection.' using errcode = '22023';
    end if;
    if v_item.status = 'removed' then
      if not coalesce(p_return_to_service, false) then
        raise exception 'This item is removed from service. Tick "return to service" if it was repaired and proof tested.' using errcode = '22023';
      end if;
      if v_notes is null then
        raise exception 'Say how the item was repaired and tested before returning it to service.' using errcode = '22023';
      end if;
      v_return := true;
    end if;
  end if;

  insert into public.forge_rigging_inspections (
    organization_id, rigging_item_id, location_id, inspected_on, inspector_personnel_id, inspector_name, result, findings, notes,
    removed_from_service, returned_to_service, performed_by_user_id
  )
  values (
    p_organization_id, v_item.id, v_item.location_id, v_on, p_inspector_personnel_id, left(v_inspector, 200), p_result, v_findings,
    left(v_notes, 4000), v_remove, v_return, p_actor_user_id
  )
  returning id into v_id;

  update public.forge_rigging_items
  set last_inspected_on = case when p_result = 'pass' and (last_inspected_on is null or v_on > last_inspected_on) then v_on else last_inspected_on end,
      status = case when v_remove then 'removed' when v_return then 'in_service' else status end,
      status_reason = case when v_remove then left(concat_ws('; ', nullif(array_to_string(v_findings, ', '), ''), v_notes), 1000) when v_return then left(v_notes, 1000) else status_reason end,
      status_changed_at = case when v_remove or v_return then now() else status_changed_at end,
      status_changed_by = case when v_remove or v_return then p_actor_user_id else status_changed_by end,
      updated_at = now()
  where id = v_item.id;

  perform public.forge_crane_log(p_organization_id, null, v_item.id, null, null, 'inspection',
    case when p_result = 'pass' and v_return then 'Inspection passed; returned to service'
         when p_result = 'pass' then 'Inspection passed'
         when v_remove then 'Inspection failed; removed from service'
         else 'Inspection failed' end,
    p_actor_user_id, v_inspector, jsonb_build_object('inspection_id', v_id, 'findings', to_jsonb(v_findings)));

  return v_id;
end;
$$;

-- remove (from service, with a reason) or destroy (final). Returning to service goes through a passing inspection.
create or replace function public.forge_rigging_set_status(p_organization_id uuid, p_rigging_item_id uuid, p_actor_user_id uuid, p_action text, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.forge_rigging_items;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  perform set_config('forge.crane_workflow', 'on', true);

  select * into v_item from public.forge_rigging_items where id = p_rigging_item_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Rigging item not found.' using errcode = 'P0002';
  end if;
  if v_reason is null then
    raise exception 'Give a reason.' using errcode = '22023';
  end if;
  if p_action = 'remove' then
    if v_item.status <> 'in_service' then
      raise exception 'Only an item in service can be removed from service.' using errcode = '22023';
    end if;
  elsif p_action = 'destroy' then
    if v_item.status = 'destroyed' then
      raise exception 'This item is already destroyed.' using errcode = '22023';
    end if;
  else
    raise exception 'Unknown action.' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.forge_lift_plan_rigging r join public.forge_lift_plans p on p.id = r.lift_plan_id
    where r.rigging_item_id = v_item.id and p.status in ('submitted','approved')
  ) and p_action = 'destroy' then
    raise exception 'This item is on a submitted or approved lift plan. Take it off the plan first.' using errcode = '22023';
  end if;

  update public.forge_rigging_items
  set status = case when p_action = 'remove' then 'removed' else 'destroyed' end, status_reason = left(v_reason, 1000),
      status_changed_at = now(), status_changed_by = p_actor_user_id, updated_at = now()
  where id = v_item.id;

  perform public.forge_crane_log(p_organization_id, null, v_item.id, null, null, case when p_action = 'remove' then 'removed' else 'destroyed' end,
    case when p_action = 'remove' then 'Removed from service: ' else 'Destroyed: ' end || v_reason, p_actor_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Qualifications
-- ---------------------------------------------------------------------------

-- Qualify (or re-qualify) a person as crane operator, rigger or signal person. Operators of mobile and tower cranes need a
-- third-party certification (1926.1427), lasting at most 5 years, plus the employer's evaluation. Employer-based
-- qualifications last employer_qualification_months from the evaluation unless an earlier expiry is given.
create or replace function public.forge_crane_qualify(
  p_organization_id uuid,
  p_actor_user_id uuid,
  p_personnel_id uuid,
  p_role text,
  p_crane_types text[],
  p_basis text,
  p_certifying_body text,
  p_certificate_number text,
  p_issued_on date,
  p_expires_on date,
  p_evaluated_on date,
  p_evaluator_name text,
  p_evaluator_personnel_id uuid default null,
  p_notes text default null,
  p_restrictions text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_crane_settings := public.forge_crane_settings_for(p_organization_id);
  v_person public.forge_personnel;
  v_existing public.forge_crane_qualifications;
  v_types text[];
  v_needs_cert boolean := false;
  v_body text := nullif(btrim(coalesce(p_certifying_body, '')), '');
  v_number text := nullif(btrim(coalesce(p_certificate_number, '')), '');
  v_evaluator text := nullif(btrim(coalesce(p_evaluator_name, '')), '');
  v_expires date := p_expires_on;
  v_limit date;
  v_id uuid;
  v_action text;
begin
  perform set_config('forge.crane_workflow', 'on', true);

  if p_role not in ('operator','rigger','signal_person') then
    raise exception 'Choose operator, rigger or signal person.' using errcode = '22023';
  end if;
  if p_basis not in ('certification','employer') then
    raise exception 'Choose certification or employer qualification.' using errcode = '22023';
  end if;
  select * into v_person from public.forge_personnel where id = p_personnel_id and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'That person is not in this company.' using errcode = '22023';
  end if;
  if coalesce(v_person.employment_status, 'active') <> 'active' then
    raise exception 'Only active personnel can be qualified.' using errcode = '22023';
  end if;
  if v_person.auth_user_id is not null and v_person.auth_user_id = p_actor_user_id then
    raise exception 'You can''t qualify yourself.' using errcode = '42501';
  end if;

  if p_role = 'operator' then
    select array_agg(distinct t order by t) into v_types from unnest(coalesce(p_crane_types, '{}')) t where t is not null;
    if v_types is null or cardinality(v_types) = 0 then
      raise exception 'Choose the crane types this operator may operate.' using errcode = '22023';
    end if;
    if not (v_types <@ array['overhead_bridge','gantry','semi_gantry','jib','monorail','hoist','truck_mounted','all_terrain','rough_terrain','crawler','carry_deck','boom_truck','articulating','tower','other']::text[]) then
      raise exception 'Unknown crane type.' using errcode = '22023';
    end if;
    v_needs_cert := exists (select 1 from unnest(v_types) t where public.forge_crane_group(t) in ('mobile','tower'));
    if v_needs_cert and p_basis <> 'certification' then
      raise exception 'Mobile and tower crane operators need a certification from an accredited body (OSHA 1926.1427).' using errcode = '22023';
    end if;
    -- 1926.1427(f): the employer still evaluates every operator.
    if p_evaluated_on is null or v_evaluator is null then
      raise exception 'Enter the employer''s evaluation of the operator: date and evaluator.' using errcode = '22023';
    end if;
  else
    v_types := null;
  end if;

  if p_basis = 'certification' then
    if v_body is null or v_number is null then
      raise exception 'Enter the certifying body and certificate number.' using errcode = '22023';
    end if;
    if p_issued_on is null then
      raise exception 'Enter the date the certification was issued.' using errcode = '22023';
    end if;
    if v_expires is null then
      raise exception 'Enter the certification''s expiry date.' using errcode = '22023';
    end if;
    if v_expires <= p_issued_on then
      raise exception 'The expiry must be after the issue date.' using errcode = '22023';
    end if;
    if v_needs_cert and v_expires > (p_issued_on + interval '5 years')::date then
      raise exception 'Operator certifications last at most 5 years.' using errcode = '22023';
    end if;
  else
    if p_evaluated_on is null or v_evaluator is null then
      raise exception 'Enter the evaluation: date and evaluator.' using errcode = '22023';
    end if;
    v_limit := (p_evaluated_on + make_interval(months => v_settings.employer_qualification_months))::date;
    if v_expires is null then
      v_expires := v_limit;
    elsif v_expires > v_limit then
      raise exception 'Employer qualifications last at most % months from the evaluation.', v_settings.employer_qualification_months using errcode = '22023';
    end if;
  end if;

  if coalesce(p_issued_on, p_evaluated_on) > public.forge_crane_today(p_organization_id) or p_evaluated_on > public.forge_crane_today(p_organization_id) then
    raise exception 'Issue and evaluation dates can''t be in the future.' using errcode = '22023';
  end if;
  if v_expires < public.forge_crane_today(p_organization_id) then
    raise exception 'That qualification has already expired.' using errcode = '22023';
  end if;
  if p_evaluator_personnel_id is not null then
    if p_evaluator_personnel_id = p_personnel_id then
      raise exception 'People can''t evaluate themselves.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.forge_personnel where id = p_evaluator_personnel_id and organization_id = p_organization_id) then
      raise exception 'The evaluator is not in this company.' using errcode = '22023';
    end if;
  end if;

  select * into v_existing from public.forge_crane_qualifications
  where organization_id = p_organization_id and personnel_id = p_personnel_id and role = p_role for update;

  if found then
    v_action := case when v_existing.status = 'active' then 'renewed' else 'qualified' end;
    update public.forge_crane_qualifications
    set status = 'active', crane_types = v_types, basis = p_basis, certifying_body = v_body, certificate_number = v_number,
        issued_on = p_issued_on, evaluated_on = p_evaluated_on, evaluator_name = left(v_evaluator, 200), evaluator_personnel_id = p_evaluator_personnel_id,
        expires_on = v_expires, notes = nullif(btrim(coalesce(p_notes, '')), ''), restrictions = nullif(btrim(coalesce(p_restrictions, '')), ''),
        qualified_by = p_actor_user_id, qualified_at = now(),
        suspended_at = null, suspended_by = null, suspend_reason = null, revoked_at = null, revoked_by = null, revoke_reason = null,
        updated_at = now()
    where id = v_existing.id
    returning id into v_id;
  else
    v_action := 'qualified';
    insert into public.forge_crane_qualifications (
      organization_id, personnel_id, role, status, crane_types, basis, certifying_body, certificate_number, issued_on, evaluated_on,
      evaluator_name, evaluator_personnel_id, expires_on, notes, restrictions, qualified_by, created_by
    )
    values (
      p_organization_id, p_personnel_id, p_role, 'active', v_types, p_basis, v_body, v_number, p_issued_on, p_evaluated_on,
      left(v_evaluator, 200), p_evaluator_personnel_id, v_expires, nullif(btrim(coalesce(p_notes, '')), ''), nullif(btrim(coalesce(p_restrictions, '')), ''),
      p_actor_user_id, p_actor_user_id
    )
    returning id into v_id;
  end if;

  perform public.forge_crane_log(p_organization_id, null, null, v_id, null, v_action,
    initcap(replace(public.forge_crane_role_label(p_role), 'qualified ', '')) || case when v_action = 'renewed' then ' qualification renewed until ' else ' qualified until ' end
      || to_char(v_expires, 'FMMonth FMDD, YYYY')
      || case when p_basis = 'certification' then ' (' || v_body || ' ' || v_number || ')' else ' (evaluated by ' || v_evaluator || ')' end,
    p_actor_user_id, null,
    jsonb_build_object('role', p_role, 'crane_types', to_jsonb(v_types), 'basis', p_basis, 'expires_on', v_expires));

  return v_id;
end;
$$;

-- suspend / reinstate / revoke. A reason is needed for suspend and revoke.
create or replace function public.forge_crane_set_qualification_status(
  p_organization_id uuid,
  p_qualification_id uuid,
  p_actor_user_id uuid,
  p_action text,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_q public.forge_crane_qualifications;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_self uuid;
begin
  perform set_config('forge.crane_workflow', 'on', true);

  select * into v_q from public.forge_crane_qualifications where id = p_qualification_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Qualification not found.' using errcode = 'P0002';
  end if;
  select auth_user_id into v_self from public.forge_personnel where id = v_q.personnel_id;
  if v_self is not null and v_self = p_actor_user_id and p_action = 'reinstate' then
    raise exception 'You can''t reinstate yourself.' using errcode = '42501';
  end if;
  if p_action <> 'reinstate' and v_reason is null then
    raise exception 'Give a reason.' using errcode = '22023';
  end if;

  if p_action = 'suspend' then
    if v_q.status <> 'active' then
      raise exception 'Only an active qualification can be suspended.' using errcode = '22023';
    end if;
    update public.forge_crane_qualifications
    set status = 'suspended', suspended_at = now(), suspended_by = p_actor_user_id, suspend_reason = left(v_reason, 1000), updated_at = now()
    where id = v_q.id;
    perform public.forge_crane_log(p_organization_id, null, null, v_q.id, null, 'suspended', 'Suspended: ' || v_reason, p_actor_user_id);
  elsif p_action = 'reinstate' then
    if v_q.status <> 'suspended' then
      raise exception 'Only a suspended qualification can be reinstated.' using errcode = '22023';
    end if;
    update public.forge_crane_qualifications
    set status = 'active', suspended_at = null, suspended_by = null, suspend_reason = null, updated_at = now()
    where id = v_q.id;
    perform public.forge_crane_log(p_organization_id, null, null, v_q.id, null, 'reinstated', 'Reinstated' || coalesce(': ' || v_reason, ''), p_actor_user_id);
  elsif p_action = 'revoke' then
    if v_q.status = 'revoked' then
      raise exception 'This qualification is already revoked.' using errcode = '22023';
    end if;
    update public.forge_crane_qualifications
    set status = 'revoked', revoked_at = now(), revoked_by = p_actor_user_id, revoke_reason = left(v_reason, 1000), updated_at = now()
    where id = v_q.id;
    perform public.forge_crane_log(p_organization_id, null, null, v_q.id, null, 'revoked', 'Revoked: ' || v_reason, p_actor_user_id);
  else
    raise exception 'Unknown action.' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Lift plans
-- ---------------------------------------------------------------------------

-- Rated capacity of one rigging line in a plan (mirrors forgeCraneRules.effectiveCapacity).
-- Slings: WLL x hitch factor (choker 0.75, chain choker 0.80, basket 2.0) x sin(sling angle from horizontal).
create or replace function public.forge_rigging_effective_wll(p_category text, p_item_type text, p_wll numeric, p_hitch text, p_angle integer)
returns numeric
language sql
immutable
as $$
  select case
    when p_category <> 'sling' then p_wll
    else floor(p_wll
      * case p_hitch when 'choker' then case when p_item_type = 'chain_sling' then 0.80 else 0.75 end when 'basket' then 2.0 else 1.0 end
      * sin(radians(coalesce(p_angle, 90))))
  end;
$$;

-- Everything about a lift plan that decides whether it can go ahead: gross load, % of capacity, critical or standard and
-- why, and every problem. Returns {gross_load_lb, percent_capacity, category, critical_reasons[], problems[], rigging[]}.
create or replace function public.forge_lift_plan_evaluate(p_organization_id uuid, p_lift_plan_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_plan public.forge_lift_plans;
  v_settings public.forge_crane_settings := public.forge_crane_settings_for(p_organization_id);
  v_crane public.forge_cranes;
  v_asset public.forge_assets;
  v_group text;
  v_problems text[] := '{}';
  v_reasons text[] := '{}';
  v_gross numeric;
  v_percent numeric;
  v_category text;
  v_rload numeric;
  v_legs integer;
  v_per_leg numeric;
  v_row record;
  v_eff numeric;
  v_req numeric;
  v_rigging jsonb := '[]'::jsonb;
  v_problem text;
  v_on date;
begin
  select * into v_plan from public.forge_lift_plans where id = p_lift_plan_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Lift plan not found.' using errcode = 'P0002';
  end if;
  v_on := coalesce(v_plan.lift_date, public.forge_crane_today(p_organization_id));

  -- The lift
  if v_plan.lift_date is null then
    v_problems := array_append(v_problems, ('Enter the lift date.')::text);
  end if;
  if nullif(btrim(coalesce(v_plan.load_description, '')), '') is null then
    v_problems := array_append(v_problems, ('Describe the load.')::text);
  end if;
  if v_plan.load_weight_lb is null then
    v_problems := array_append(v_problems, ('Enter the load weight.')::text);
  end if;
  if v_plan.weight_source is null then
    v_problems := array_append(v_problems, ('Say how the load weight is known.')::text);
  end if;

  -- The crane
  if v_plan.crane_id is null then
    v_problems := array_append(v_problems, ('Choose the crane.')::text);
  else
    select * into v_crane from public.forge_cranes where id = v_plan.crane_id;
    select * into v_asset from public.forge_assets where id = v_crane.asset_id;
    v_group := public.forge_crane_group(v_crane.crane_type);
    if v_asset.retired_at is not null or v_asset.status = 'retired' then
      v_problems := array_append(v_problems, ('The crane is retired.')::text);
    elsif v_asset.status = 'out_of_service' then
      v_problems := array_append(v_problems, ('The crane is out of service.')::text);
    elsif v_asset.status <> 'active' then
      v_problems := array_append(v_problems, ('The crane is not in service.')::text);
    end if;
    if v_crane.periodic_inspected_on is null then
      v_problems := array_append(v_problems, ('The crane has no periodic (annual) inspection on record.')::text);
    elsif (v_crane.periodic_inspected_on + make_interval(months => v_settings.periodic_months))::date < v_on then
      v_problems := array_append(v_problems, (('The crane''s periodic inspection is overdue (last done ' || to_char(v_crane.periodic_inspected_on, 'FMMonth FMDD, YYYY') || ').'))::text);
    end if;
    if v_group in ('mobile','tower') and v_plan.radius_ft is null then
      v_problems := array_append(v_problems, ('Enter the lift radius.')::text);
    end if;
    if v_plan.capacity_at_radius_lb is null then
      v_problems := array_append(v_problems, ('Enter the crane''s rated capacity for this configuration and radius (from the load chart).')::text);
    elsif v_plan.capacity_at_radius_lb > v_crane.rated_capacity_lb then
      v_problems := array_append(v_problems, (('The capacity at the radius can''t be more than the crane''s rated capacity (' || to_char(v_crane.rated_capacity_lb, 'FM999,999,990') || ' lb).'))::text);
    end if;
    if v_crane.max_radius_ft is not null and v_plan.radius_ft > v_crane.max_radius_ft then
      v_problems := array_append(v_problems, (('The radius is beyond the crane''s maximum (' || v_crane.max_radius_ft || ' ft).'))::text);
    end if;
  end if;

  -- Load and capacity
  if v_plan.load_weight_lb is not null then
    v_gross := v_plan.load_weight_lb + coalesce(v_plan.rigging_weight_lb, 0) + coalesce(v_plan.deductions_lb, 0);
    if v_plan.capacity_at_radius_lb is not null then
      v_percent := trim_scale(round(v_gross / v_plan.capacity_at_radius_lb * 100, 1));
      if v_percent > 100 then
        v_problems := array_append(v_problems, (('The lift is ' || v_percent || '% of the crane''s capacity at that radius. More than 100% is never allowed.'))::text);
      end if;
    end if;
  end if;

  -- Critical?
  if v_percent is not null and v_percent >= v_settings.critical_lift_percent then
    v_reasons := array_append(v_reasons, ((v_percent || '% of capacity (critical from ' || v_settings.critical_lift_percent || '%)'))::text);
  end if;
  if v_plan.multi_crane then v_reasons := array_append(v_reasons, ('More than one crane'::text)::text); end if;
  if v_plan.personnel_lift then v_reasons := array_append(v_reasons, ('Lifts personnel'::text)::text); end if;
  if v_plan.over_occupied then v_reasons := array_append(v_reasons, ('Over occupied areas'::text)::text); end if;
  if v_plan.blind_lift then v_reasons := array_append(v_reasons, ('Blind lift'::text)::text); end if;
  if v_plan.power_line_distance_ft is not null and v_plan.power_line_distance_ft < v_settings.power_line_clearance_ft then
    v_reasons := array_append(v_reasons, (('Within ' || v_settings.power_line_clearance_ft || ' ft of power lines'))::text);
    if nullif(btrim(coalesce(v_plan.power_line_measures, '')), '') is null then
      v_problems := array_append(v_problems, ('Describe the power line precautions: de-energized, a spotter, a proximity alarm or a range limiter (OSHA 1926.1408).')::text);
    end if;
  end if;
  if nullif(btrim(coalesce(v_plan.other_critical_reason, '')), '') is not null then
    v_reasons := array_append(v_reasons, (btrim(v_plan.other_critical_reason))::text);
  end if;
  v_category := case when cardinality(v_reasons) > 0 then 'critical' else 'standard' end;

  if v_category = 'critical' then
    if v_plan.weight_source = 'estimate' then
      v_problems := array_append(v_problems, ('A critical lift needs a verified load weight, not an estimate.')::text);
    end if;
    if v_plan.director_personnel_id is null then
      v_problems := array_append(v_problems, ('Name the lift director for a critical lift.')::text);
    end if;
    if nullif(btrim(coalesce(v_plan.steps, '')), '') is null then
      v_problems := array_append(v_problems, ('Write out the lift steps for a critical lift.')::text);
    end if;
  end if;

  -- Crew
  if v_plan.operator_personnel_id is null then
    v_problems := array_append(v_problems, ('Name the crane operator.')::text);
  elsif v_settings.require_qualified_crew then
    v_problem := public.forge_crane_qualification_problem(p_organization_id, v_plan.operator_personnel_id, 'operator', v_crane.crane_type, v_on);
    if v_problem is not null then v_problems := array_append(v_problems, (v_problem)::text); end if;
  end if;
  if v_plan.rigger_personnel_id is null then
    v_problems := array_append(v_problems, ('Name the rigger.')::text);
  elsif v_settings.require_qualified_crew then
    v_problem := public.forge_crane_qualification_problem(p_organization_id, v_plan.rigger_personnel_id, 'rigger', null, v_on);
    if v_problem is not null then v_problems := array_append(v_problems, (v_problem)::text); end if;
  end if;
  if v_plan.blind_lift and v_plan.signal_personnel_id is null then
    v_problems := array_append(v_problems, ('A blind lift needs a signal person.')::text);
  end if;
  if v_plan.signal_personnel_id is not null then
    if v_plan.signal_personnel_id = v_plan.operator_personnel_id then
      v_problems := array_append(v_problems, ('The operator can''t also be the signal person.')::text);
    elsif v_settings.require_qualified_crew then
      v_problem := public.forge_crane_qualification_problem(p_organization_id, v_plan.signal_personnel_id, 'signal_person', null, v_on);
      if v_problem is not null then v_problems := array_append(v_problems, (v_problem)::text); end if;
    end if;
  end if;

  -- Rigging
  select count(*) filter (where i.category = 'sling' and r.share = 'leg') into v_legs
  from public.forge_lift_plan_rigging r join public.forge_rigging_items i on i.id = r.rigging_item_id
  where r.lift_plan_id = v_plan.id;
  v_rload := coalesce(v_plan.load_weight_lb, 0) + coalesce(v_plan.rigging_weight_lb, 0);
  -- With 3 or more legs, assume only 2 carry the load (ASME B30.9 for non-equalized hitches).
  v_per_leg := v_rload / greatest(least(v_legs, 2), 1);

  if not exists (select 1 from public.forge_lift_plan_rigging where lift_plan_id = v_plan.id) then
    v_problems := array_append(v_problems, ('List the rigging gear for the lift.')::text);
  end if;

  for v_row in
    select r.*, i.tag_number, i.item_type, i.category, i.wll_lb, i.status as item_status, i.last_inspected_on
    from public.forge_lift_plan_rigging r join public.forge_rigging_items i on i.id = r.rigging_item_id
    where r.lift_plan_id = v_plan.id
    order by r.sort_order, i.tag_number
  loop
    if v_row.item_status <> 'in_service' then
      v_problems := array_append(v_problems, ((v_row.tag_number || ' is ' || case when v_row.item_status = 'destroyed' then 'destroyed' else 'removed from service' end || '.'))::text);
    end if;
    if v_row.last_inspected_on is null then
      v_problems := array_append(v_problems, ((v_row.tag_number || ' has no inspection on record.'))::text);
    elsif (v_row.last_inspected_on + make_interval(months => v_settings.rigging_inspection_months))::date < v_on then
      v_problems := array_append(v_problems, ((v_row.tag_number || '''s inspection is overdue (last done ' || to_char(v_row.last_inspected_on, 'FMMonth FMDD, YYYY') || ').'))::text);
    end if;
    if v_row.category = 'sling' and v_row.hitch = 'none' then
      v_problems := array_append(v_problems, (('Choose the hitch for ' || v_row.tag_number || '.'))::text);
    end if;
    if v_row.category = 'sling' and coalesce(v_row.sling_angle_deg, 90) < 30 then
      v_problems := array_append(v_problems, ((v_row.tag_number || ': sling angles under 30° are not allowed.'))::text);
    end if;

    v_eff := public.forge_rigging_effective_wll(v_row.category, v_row.item_type, v_row.wll_lb, v_row.hitch, v_row.sling_angle_deg);
    v_req := ceil(case when v_row.share = 'full' or v_row.category = 'below_hook' then v_rload else v_per_leg end);
    if v_plan.load_weight_lb is not null and v_eff < v_req then
      v_problems := v_problems || (v_row.tag_number || ': rated ' || to_char(v_eff, 'FM999,999,990') || ' lb' ||
        case when v_row.category = 'sling' then ' in a ' || v_row.hitch || ' hitch at ' || coalesce(v_row.sling_angle_deg, 90) || '°' else '' end ||
        ', less than its share of the load (' || to_char(v_req, 'FM999,999,990') || ' lb).');
    end if;
    v_rigging := v_rigging || jsonb_build_array(jsonb_build_object('rigging_item_id', v_row.rigging_item_id, 'tag_number', v_row.tag_number, 'effective_wll_lb', v_eff, 'required_lb', v_req));
  end loop;

  return jsonb_build_object(
    'gross_load_lb', v_gross,
    'percent_capacity', v_percent,
    'category', v_category,
    'critical_reasons', to_jsonb(v_reasons),
    'problems', to_jsonb(v_problems),
    'rigging', v_rigging,
    'legs', v_legs
  );
end;
$$;

-- Create (p_lift_plan_id null) or change a draft lift plan, with its rigging: [{rigging_item_id, hitch, sling_angle_deg, share}].
-- A draft saves with details missing; submitting checks everything.
create or replace function public.forge_lift_plan_save(p_organization_id uuid, p_actor_user_id uuid, p_lift_plan_id uuid, p_data jsonb, p_rigging jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.forge_lift_plans;
  v_id uuid := p_lift_plan_id;
  v_crane uuid := nullif(p_data->>'crane_id', '')::uuid;
  v_location uuid;
  v_title text := nullif(btrim(coalesce(p_data->>'title', '')), '');
  v_year text := to_char(public.forge_crane_today(p_organization_id), 'YYYY');
  v_seq integer;
  v_number text;
  v_row jsonb;
  v_item public.forge_rigging_items;
  v_sort integer := 0;
  v_person uuid;
  v_key text;
begin
  perform set_config('forge.crane_workflow', 'on', true);

  if v_title is null then
    raise exception 'Give the lift a title.' using errcode = '22023';
  end if;
  if v_crane is not null then
    select a.location_id into v_location
    from public.forge_cranes c join public.forge_assets a on a.id = c.asset_id
    where c.id = v_crane and c.organization_id = p_organization_id;
    if not found then
      raise exception 'That crane is not in this company.' using errcode = '22023';
    end if;
  end if;
  foreach v_key in array array['operator_personnel_id','rigger_personnel_id','signal_personnel_id','director_personnel_id'] loop
    v_person := nullif(p_data->>v_key, '')::uuid;
    if v_person is not null and not exists (select 1 from public.forge_personnel where id = v_person and organization_id = p_organization_id) then
      raise exception 'A crew member is not in this company.' using errcode = '22023';
    end if;
  end loop;
  if nullif(p_data->>'lift_date', '')::date < public.forge_crane_today(p_organization_id) then
    raise exception 'The lift date can''t be in the past.' using errcode = '22023';
  end if;

  if v_id is null then
    perform pg_advisory_xact_lock(hashtext('forge_lift_plan_number:' || p_organization_id::text));
    select coalesce(max(nullif(split_part(plan_number, '-', 3), '')::integer), 0) + 1 into v_seq
    from public.forge_lift_plans where organization_id = p_organization_id and plan_number like 'LP-' || v_year || '-%';
    v_number := 'LP-' || v_year || '-' || lpad(v_seq::text, 4, '0');
    insert into public.forge_lift_plans (organization_id, plan_number, title, planned_by)
    values (p_organization_id, v_number, v_title, p_actor_user_id)
    returning id into v_id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_id, 'created', 'Lift plan ' || v_number || ' started', p_actor_user_id);
  else
    select * into v_plan from public.forge_lift_plans where id = v_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'Lift plan not found.' using errcode = 'P0002';
    end if;
    if v_plan.status <> 'draft' then
      raise exception 'Only a draft lift plan can be changed. Send it back to draft first.' using errcode = '22023';
    end if;
  end if;

  update public.forge_lift_plans
  set crane_id = v_crane,
      location_id = v_location,
      title = left(v_title, 300),
      lift_date = nullif(p_data->>'lift_date', '')::date,
      load_description = nullif(btrim(coalesce(p_data->>'load_description', '')), ''),
      load_weight_lb = nullif(p_data->>'load_weight_lb', '')::numeric,
      weight_source = nullif(p_data->>'weight_source', ''),
      rigging_weight_lb = nullif(p_data->>'rigging_weight_lb', '')::numeric,
      deductions_lb = nullif(p_data->>'deductions_lb', '')::numeric,
      radius_ft = nullif(p_data->>'radius_ft', '')::numeric,
      boom_length_ft = nullif(p_data->>'boom_length_ft', '')::numeric,
      capacity_at_radius_lb = nullif(p_data->>'capacity_at_radius_lb', '')::numeric,
      crane_configuration = nullif(btrim(coalesce(p_data->>'crane_configuration', '')), ''),
      ground_conditions = nullif(btrim(coalesce(p_data->>'ground_conditions', '')), ''),
      wind_limit_mph = nullif(p_data->>'wind_limit_mph', '')::integer,
      exclusion_zone = nullif(btrim(coalesce(p_data->>'exclusion_zone', '')), ''),
      communication = nullif(p_data->>'communication', ''),
      steps = nullif(btrim(coalesce(p_data->>'steps', '')), ''),
      hazards = nullif(btrim(coalesce(p_data->>'hazards', '')), ''),
      multi_crane = coalesce((p_data->>'multi_crane')::boolean, false),
      personnel_lift = coalesce((p_data->>'personnel_lift')::boolean, false),
      over_occupied = coalesce((p_data->>'over_occupied')::boolean, false),
      blind_lift = coalesce((p_data->>'blind_lift')::boolean, false),
      power_line_distance_ft = nullif(p_data->>'power_line_distance_ft', '')::numeric,
      power_line_measures = nullif(btrim(coalesce(p_data->>'power_line_measures', '')), ''),
      other_critical_reason = nullif(btrim(coalesce(p_data->>'other_critical_reason', '')), ''),
      operator_personnel_id = nullif(p_data->>'operator_personnel_id', '')::uuid,
      rigger_personnel_id = nullif(p_data->>'rigger_personnel_id', '')::uuid,
      signal_personnel_id = nullif(p_data->>'signal_personnel_id', '')::uuid,
      director_personnel_id = nullif(p_data->>'director_personnel_id', '')::uuid,
      updated_at = now()
  where id = v_id;

  if p_rigging is not null then
    if jsonb_typeof(p_rigging) <> 'array' then
      raise exception 'Rigging must be a list.' using errcode = '22023';
    end if;
    delete from public.forge_lift_plan_rigging where lift_plan_id = v_id;
    for v_row in select * from jsonb_array_elements(p_rigging) loop
      select * into v_item from public.forge_rigging_items where id = nullif(v_row->>'rigging_item_id', '')::uuid and organization_id = p_organization_id;
      if not found then
        raise exception 'A rigging item is not in this company.' using errcode = '22023';
      end if;
      if exists (select 1 from public.forge_lift_plan_rigging where lift_plan_id = v_id and rigging_item_id = v_item.id) then
        raise exception '% is listed more than once.', v_item.tag_number using errcode = '22023';
      end if;
      v_sort := v_sort + 1;
      insert into public.forge_lift_plan_rigging (organization_id, lift_plan_id, rigging_item_id, hitch, sling_angle_deg, share, sort_order)
      values (
        p_organization_id, v_id, v_item.id,
        case when v_item.category = 'sling' then coalesce(nullif(v_row->>'hitch', ''), 'vertical') else 'none' end,
        case when v_item.category = 'sling' then coalesce(nullif(v_row->>'sling_angle_deg', '')::integer, 90) else null end,
        case when v_item.category = 'below_hook' then 'full' else coalesce(nullif(v_row->>'share', ''), 'leg') end,
        v_sort
      );
    end loop;
  end if;

  return v_id;
end;
$$;

-- submit / approve / return (to draft, with a reason) / complete / cancel (with a reason).
create or replace function public.forge_lift_plan_transition(p_organization_id uuid, p_lift_plan_id uuid, p_actor_user_id uuid, p_action text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.forge_lift_plans;
  v_settings public.forge_crane_settings := public.forge_crane_settings_for(p_organization_id);
  v_eval jsonb;
  v_problems text[];
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_crane public.forge_cranes;
begin
  perform set_config('forge.crane_workflow', 'on', true);

  select * into v_plan from public.forge_lift_plans where id = p_lift_plan_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Lift plan not found.' using errcode = 'P0002';
  end if;

  if p_action in ('submit','approve','complete') then
    v_eval := public.forge_lift_plan_evaluate(p_organization_id, v_plan.id);
    select coalesce(array_agg(value), '{}') into v_problems from jsonb_array_elements_text(v_eval->'problems');
  end if;

  if p_action = 'submit' then
    if v_plan.status <> 'draft' then
      raise exception 'Only a draft can be submitted.' using errcode = '22023';
    end if;
    if v_plan.lift_date < public.forge_crane_today(p_organization_id) then
      raise exception 'The lift date is in the past. Change it before submitting.' using errcode = '22023';
    end if;
    if cardinality(v_problems) > 0 then
      raise exception '%', v_problems[1] using errcode = '22023', detail = array_to_string(v_problems, E'\n');
    end if;
    update public.forge_lift_plans
    set status = 'submitted', submitted_by = p_actor_user_id, submitted_at = now(),
        gross_load_lb = (v_eval->>'gross_load_lb')::numeric, percent_capacity = (v_eval->>'percent_capacity')::numeric,
        category = v_eval->>'category', critical_reasons = array(select jsonb_array_elements_text(v_eval->'critical_reasons')),
        return_reason = null, updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'submitted',
      'Submitted for approval (' || (v_eval->>'category') || ' lift, ' || coalesce(v_eval->>'percent_capacity', '?') || '% of capacity)', p_actor_user_id);

  elsif p_action = 'approve' then
    if v_plan.status <> 'submitted' then
      raise exception 'Only a submitted plan can be approved.' using errcode = '22023';
    end if;
    if cardinality(v_problems) > 0 then
      raise exception '%', v_problems[1] using errcode = '22023', detail = array_to_string(v_problems, E'\n');
    end if;
    if p_actor_user_id is not null and p_actor_user_id in (v_plan.planned_by, v_plan.submitted_by) then
      if v_eval->>'category' = 'critical' then
        raise exception 'A critical lift must be approved by someone other than its planner.' using errcode = '42501';
      elsif not v_settings.allow_self_approve_standard then
        raise exception 'Lift plans must be approved by someone other than their planner.' using errcode = '42501';
      end if;
    end if;
    update public.forge_lift_plans
    set status = 'approved', approved_by = p_actor_user_id, approved_at = now(),
        gross_load_lb = (v_eval->>'gross_load_lb')::numeric, percent_capacity = (v_eval->>'percent_capacity')::numeric,
        category = v_eval->>'category', critical_reasons = array(select jsonb_array_elements_text(v_eval->'critical_reasons')),
        updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'approved', 'Approved' || coalesce(': ' || v_note, ''), p_actor_user_id);

  elsif p_action = 'return' then
    if v_plan.status not in ('submitted','approved') then
      raise exception 'Only a submitted or approved plan can be sent back.' using errcode = '22023';
    end if;
    if v_note is null then
      raise exception 'Say why the plan is sent back.' using errcode = '22023';
    end if;
    update public.forge_lift_plans
    set status = 'draft', returned_by = p_actor_user_id, returned_at = now(), return_reason = left(v_note, 1000),
        approved_by = null, approved_at = null, updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'returned', 'Sent back to draft: ' || v_note, p_actor_user_id);

  elsif p_action = 'complete' then
    if v_plan.status <> 'approved' then
      raise exception 'Only an approved plan can be completed.' using errcode = '22023';
    end if;
    if v_plan.lift_date > public.forge_crane_today(p_organization_id) then
      raise exception 'The lift is planned for %. Complete it on the day.', to_char(v_plan.lift_date, 'FMMonth FMDD, YYYY') using errcode = '22023';
    end if;
    if cardinality(v_problems) > 0 then
      raise exception '%', v_problems[1] using errcode = '22023', detail = array_to_string(v_problems, E'\n');
    end if;
    -- The crane's latest shift inspection must be today, with no critical defect, and after its last change of service
    -- status (a pass this morning doesn't count once the crane has since failed and been repaired).
    if v_settings.require_frequent_inspection and not exists (
      select 1
      from (
        select i.* from public.forge_crane_inspections i
        where i.crane_id = v_plan.crane_id and i.kind = 'frequent'
        order by i.performed_at desc
        limit 1
      ) i
      join public.forge_cranes c on c.id = i.crane_id
      where i.inspected_on = public.forge_crane_today(p_organization_id) and not i.took_out_of_service
        and not exists (select 1 from public.forge_crane_defects d where d.inspection_id = i.id and d.critical)
        and i.performed_at > coalesce((select max(h.changed_at) from public.forge_asset_status_history h where h.asset_id = c.asset_id), '-infinity'::timestamptz)
    ) then
      raise exception 'Do a shift inspection of the crane today before completing the lift.' using errcode = '22023';
    end if;
    update public.forge_lift_plans
    set status = 'completed', completed_by = p_actor_user_id, completed_at = now(), completion_notes = left(v_note, 4000), updated_at = now()
    where id = v_plan.id;
    select * into v_crane from public.forge_cranes where id = v_plan.crane_id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'completed', 'Lift completed' || coalesce(': ' || v_note, ''), p_actor_user_id);
    perform public.forge_crane_log(p_organization_id, v_plan.crane_id, null, null, null, 'lift', 'Lift ' || v_plan.plan_number || ' completed: ' || v_plan.title, p_actor_user_id,
      null, jsonb_build_object('lift_plan_id', v_plan.id));

  elsif p_action = 'cancel' then
    if v_plan.status in ('completed','canceled') then
      raise exception 'This plan is already %.', v_plan.status using errcode = '22023';
    end if;
    if v_note is null then
      raise exception 'Say why the lift is canceled.' using errcode = '22023';
    end if;
    update public.forge_lift_plans
    set status = 'canceled', canceled_by = p_actor_user_id, canceled_at = now(), cancel_reason = left(v_note, 1000), updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'canceled', 'Canceled: ' || v_note, p_actor_user_id);

  else
    raise exception 'Unknown action.' using errcode = '22023';
  end if;

  select * into v_plan from public.forge_lift_plans where id = p_lift_plan_id;
  return jsonb_build_object('status', v_plan.status, 'category', v_plan.category, 'percent_capacity', v_plan.percent_capacity);
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- Workflow-only tables: writes need forge.crane_workflow; deletes only via a cascade (or lift plan rigging inside the workflow).
create or replace function public.forge_crane_workflow_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_name text := replace(replace(replace(tg_table_name, 'forge_crane_', ''), 'forge_', ''), '_', ' ');
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    if tg_table_name = 'forge_lift_plan_rigging' and coalesce(current_setting('forge.crane_workflow', true), '') = 'on' then
      return old;
    end if;
    raise exception '% records can''t be deleted.', initcap(v_name) using errcode = '42501';
  end if;
  -- ON DELETE SET NULL from personnel, incidents, cranes and maintenance arrives from a foreign-key trigger.
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 then
    return new;
  end if;
  if coalesce(current_setting('forge.crane_workflow', true), '') <> 'on' then
    raise exception 'Use the cranes & rigging workflow to change %.', v_name using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.organization_id is distinct from old.organization_id then
    raise exception 'A record can''t move to another company.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Inspections: insert only through the workflow, never changed.
create or replace function public.forge_crane_append_only_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception 'Inspections can''t be deleted.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if pg_trigger_depth() > 1 then
      return new;
    end if;
    raise exception 'Inspections can''t be changed.' using errcode = '42501';
  end if;
  if coalesce(current_setting('forge.crane_workflow', true), '') <> 'on' then
    raise exception 'Use the cranes & rigging workflow to record an inspection.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Activity is append-only.
create or replace function public.forge_crane_activity_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  raise exception 'Cranes & rigging history can''t be changed.' using errcode = '42501';
end;
$$;

-- Crane profiles: same company as the asset; the asset never changes; the periodic date moves only through inspections.
create or replace function public.forge_cranes_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_org uuid;
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception 'Retire the crane''s equipment record instead of deleting the crane.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 and coalesce(current_setting('forge.crane_workflow', true), '') <> 'on' then
    return new;
  end if;
  if tg_op = 'UPDATE' and (new.asset_id is distinct from old.asset_id or new.organization_id is distinct from old.organization_id) then
    raise exception 'A crane profile can''t move to other equipment.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.periodic_inspected_on is distinct from old.periodic_inspected_on
     and coalesce(current_setting('forge.crane_workflow', true), '') <> 'on' then
    raise exception 'Record a periodic inspection to change the periodic inspection date.' using errcode = '42501';
  end if;
  select organization_id into v_org from public.forge_assets where id = new.asset_id;
  if v_org is distinct from new.organization_id then
    raise exception 'The equipment belongs to another company.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- Rigging items: descriptive fields are edited directly; status and inspection date only through the workflow.
create or replace function public.forge_rigging_items_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception 'Rigging items can''t be deleted. Remove them from service or mark them destroyed.' using errcode = '42501';
  end if;
  new.category := public.forge_rigging_category(new.item_type);
  if tg_op = 'INSERT' then
    if new.status <> 'in_service' and coalesce(current_setting('forge.crane_workflow', true), '') <> 'on' then
      raise exception 'New rigging items start in service.' using errcode = '42501';
    end if;
    if new.last_inspected_on > public.forge_crane_today(new.organization_id) or new.in_service_on > public.forge_crane_today(new.organization_id) then
      raise exception 'Inspection and in-service dates can''t be in the future.' using errcode = '22023';
    end if;
    return new;
  end if;
  if pg_trigger_depth() > 1 and coalesce(current_setting('forge.crane_workflow', true), '') <> 'on' then
    return new;
  end if;
  if new.organization_id is distinct from old.organization_id then
    raise exception 'A rigging item can''t move to another company.' using errcode = '42501';
  end if;
  if coalesce(current_setting('forge.crane_workflow', true), '') <> 'on' and (
    new.status is distinct from old.status or new.status_reason is distinct from old.status_reason
    or new.status_changed_at is distinct from old.status_changed_at or new.last_inspected_on is distinct from old.last_inspected_on
  ) then
    raise exception 'Use an inspection or the remove / destroy actions to change a rigging item''s status or inspection date.' using errcode = '42501';
  end if;
  if old.status = 'destroyed' and coalesce(current_setting('forge.crane_workflow', true), '') <> 'on' then
    raise exception 'A destroyed rigging item can''t be changed.' using errcode = '42501';
  end if;
  if (new.wll_lb is distinct from old.wll_lb or new.item_type is distinct from old.item_type) and exists (
    select 1 from public.forge_lift_plan_rigging r join public.forge_lift_plans p on p.id = r.lift_plan_id
    where r.rigging_item_id = new.id and p.status in ('submitted','approved')
  ) then
    raise exception 'This item is on a submitted or approved lift plan; its type and rated load can''t change.' using errcode = '22023';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- Built-in checklist items are fixed; company items stay in their company.
create or replace function public.forge_crane_inspection_items_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('forge.crane_seed', true), '') = 'on' then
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
create or replace function public.forge_crane_company_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_table_name = 'forge_crane_defects' then
    if not exists (select 1 from public.forge_cranes where id = new.crane_id and organization_id = new.organization_id) then
      raise exception 'The crane belongs to another company.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_crane_inspections' then
    if not exists (select 1 from public.forge_cranes where id = new.crane_id and organization_id = new.organization_id and asset_id = new.asset_id) then
      raise exception 'The crane belongs to another company.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_rigging_inspections' then
    if not exists (select 1 from public.forge_rigging_items where id = new.rigging_item_id and organization_id = new.organization_id) then
      raise exception 'The rigging item belongs to another company.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_crane_qualifications' then
    if not exists (select 1 from public.forge_personnel where id = new.personnel_id and organization_id = new.organization_id) then
      raise exception 'The person belongs to another company.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_lift_plans' then
    if new.crane_id is not null and not exists (select 1 from public.forge_cranes where id = new.crane_id and organization_id = new.organization_id) then
      raise exception 'The crane belongs to another company.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_lift_plan_rigging' then
    if not exists (select 1 from public.forge_lift_plans where id = new.lift_plan_id and organization_id = new.organization_id)
       or not exists (select 1 from public.forge_rigging_items where id = new.rigging_item_id and organization_id = new.organization_id) then
      raise exception 'Links stay inside one company.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_crane_incident_links' then
    if not exists (select 1 from public.forge_incidents where id = new.incident_id and organization_id = new.organization_id)
       or (new.crane_id is not null and not exists (select 1 from public.forge_cranes where id = new.crane_id and organization_id = new.organization_id))
       or (new.rigging_item_id is not null and not exists (select 1 from public.forge_rigging_items where id = new.rigging_item_id and organization_id = new.organization_id))
       or (new.lift_plan_id is not null and not exists (select 1 from public.forge_lift_plans where id = new.lift_plan_id and organization_id = new.organization_id))
       or (new.qualification_id is not null and not exists (select 1 from public.forge_crane_qualifications where id = new.qualification_id and organization_id = new.organization_id)) then
      raise exception 'Links stay inside one company.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

-- A crane with an open critical defect stays out of service, whichever screen or scan tries to return it.
create or replace function public.forge_crane_asset_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_label text;
begin
  if old.status = 'out_of_service' and new.status is distinct from old.status and new.status <> 'retired' then
    select d.item_label into v_label
    from public.forge_cranes c
    join public.forge_crane_defects d on d.crane_id = c.id and d.status = 'open' and d.critical
    where c.asset_id = new.id
    order by d.reported_at
    limit 1;
    if v_label is not null then
      raise exception 'This crane has an open critical defect (%). Close it as repaired before returning the crane to service.', v_label using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists forge_cranes_guard on public.forge_cranes;
create trigger forge_cranes_guard before insert or update or delete on public.forge_cranes
for each row execute function public.forge_cranes_guard();

drop trigger if exists forge_crane_inspection_items_guard on public.forge_crane_inspection_items;
create trigger forge_crane_inspection_items_guard before insert or update or delete on public.forge_crane_inspection_items
for each row execute function public.forge_crane_inspection_items_guard();

drop trigger if exists forge_crane_inspections_guard on public.forge_crane_inspections;
create trigger forge_crane_inspections_guard before insert or update or delete on public.forge_crane_inspections
for each row execute function public.forge_crane_append_only_guard();

drop trigger if exists forge_crane_inspections_company on public.forge_crane_inspections;
create trigger forge_crane_inspections_company before insert on public.forge_crane_inspections
for each row execute function public.forge_crane_company_guard();

drop trigger if exists forge_rigging_inspections_guard on public.forge_rigging_inspections;
create trigger forge_rigging_inspections_guard before insert or update or delete on public.forge_rigging_inspections
for each row execute function public.forge_crane_append_only_guard();

drop trigger if exists forge_rigging_inspections_company on public.forge_rigging_inspections;
create trigger forge_rigging_inspections_company before insert on public.forge_rigging_inspections
for each row execute function public.forge_crane_company_guard();

drop trigger if exists forge_rigging_items_guard on public.forge_rigging_items;
create trigger forge_rigging_items_guard before insert or update or delete on public.forge_rigging_items
for each row execute function public.forge_rigging_items_guard();

drop trigger if exists forge_crane_defects_guard on public.forge_crane_defects;
create trigger forge_crane_defects_guard before insert or update or delete on public.forge_crane_defects
for each row execute function public.forge_crane_workflow_guard();

drop trigger if exists forge_crane_defects_company on public.forge_crane_defects;
create trigger forge_crane_defects_company before insert or update on public.forge_crane_defects
for each row execute function public.forge_crane_company_guard();

drop trigger if exists forge_crane_qualifications_guard on public.forge_crane_qualifications;
create trigger forge_crane_qualifications_guard before insert or update or delete on public.forge_crane_qualifications
for each row execute function public.forge_crane_workflow_guard();

drop trigger if exists forge_crane_qualifications_company on public.forge_crane_qualifications;
create trigger forge_crane_qualifications_company before insert or update on public.forge_crane_qualifications
for each row execute function public.forge_crane_company_guard();

drop trigger if exists forge_lift_plans_guard on public.forge_lift_plans;
create trigger forge_lift_plans_guard before insert or update or delete on public.forge_lift_plans
for each row execute function public.forge_crane_workflow_guard();

drop trigger if exists forge_lift_plans_company on public.forge_lift_plans;
create trigger forge_lift_plans_company before insert or update on public.forge_lift_plans
for each row execute function public.forge_crane_company_guard();

drop trigger if exists forge_lift_plan_rigging_guard on public.forge_lift_plan_rigging;
create trigger forge_lift_plan_rigging_guard before insert or update or delete on public.forge_lift_plan_rigging
for each row execute function public.forge_crane_workflow_guard();

drop trigger if exists forge_lift_plan_rigging_company on public.forge_lift_plan_rigging;
create trigger forge_lift_plan_rigging_company before insert or update on public.forge_lift_plan_rigging
for each row execute function public.forge_crane_company_guard();

drop trigger if exists forge_crane_incident_links_company on public.forge_crane_incident_links;
create trigger forge_crane_incident_links_company before insert or update on public.forge_crane_incident_links
for each row execute function public.forge_crane_company_guard();

drop trigger if exists forge_crane_activity_guard on public.forge_crane_activity;
create trigger forge_crane_activity_guard before update or delete on public.forge_crane_activity
for each row execute function public.forge_crane_activity_guard();

drop trigger if exists forge_crane_asset_guard on public.forge_assets;
create trigger forge_crane_asset_guard before update of status on public.forge_assets
for each row execute function public.forge_crane_asset_guard();

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

alter table public.forge_crane_settings enable row level security;
alter table public.forge_cranes enable row level security;
alter table public.forge_crane_inspection_items enable row level security;
alter table public.forge_crane_inspections enable row level security;
alter table public.forge_crane_defects enable row level security;
alter table public.forge_rigging_items enable row level security;
alter table public.forge_rigging_inspections enable row level security;
alter table public.forge_crane_qualifications enable row level security;
alter table public.forge_lift_plans enable row level security;
alter table public.forge_lift_plan_rigging enable row level security;
alter table public.forge_crane_incident_links enable row level security;
alter table public.forge_crane_activity enable row level security;
alter table public.forge_crane_notice_log enable row level security;

revoke all on public.forge_crane_settings, public.forge_cranes, public.forge_crane_inspection_items, public.forge_crane_inspections,
  public.forge_crane_defects, public.forge_rigging_items, public.forge_rigging_inspections, public.forge_crane_qualifications,
  public.forge_lift_plans, public.forge_lift_plan_rigging, public.forge_crane_incident_links, public.forge_crane_activity,
  public.forge_crane_notice_log
  from anon, authenticated;

grant all on public.forge_crane_settings, public.forge_cranes, public.forge_crane_inspection_items, public.forge_crane_inspections,
  public.forge_crane_defects, public.forge_rigging_items, public.forge_rigging_inspections, public.forge_crane_qualifications,
  public.forge_lift_plans, public.forge_lift_plan_rigging, public.forge_crane_incident_links, public.forge_crane_activity,
  public.forge_crane_notice_log
  to service_role;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_crane_settings_for(uuid)',
    'forge_crane_today(uuid)',
    'forge_crane_log(uuid, uuid, uuid, uuid, uuid, text, text, uuid, text, jsonb)',
    'forge_crane_qualification_problem(uuid, uuid, text, text, date)',
    'forge_crane_create(uuid, uuid, jsonb)',
    'forge_crane_record_inspection(uuid, uuid, text, uuid, uuid, text, date, jsonb, text, text, text, text, uuid)',
    'forge_crane_report_defect(uuid, uuid, uuid, uuid, text, text, text, boolean)',
    'forge_crane_resolve_defect(uuid, uuid, uuid, text, text, boolean)',
    'forge_crane_return_to_service(uuid, uuid, uuid, text)',
    'forge_crane_take_out_of_service(uuid, uuid, uuid, text)',
    'forge_rigging_record_inspection(uuid, uuid, uuid, uuid, text, date, text, text[], text, boolean)',
    'forge_rigging_set_status(uuid, uuid, uuid, text, text)',
    'forge_crane_qualify(uuid, uuid, uuid, text, text[], text, text, text, date, date, date, text, uuid, text, text)',
    'forge_crane_set_qualification_status(uuid, uuid, uuid, text, text)',
    'forge_lift_plan_evaluate(uuid, uuid)',
    'forge_lift_plan_save(uuid, uuid, uuid, jsonb, jsonb)',
    'forge_lift_plan_transition(uuid, uuid, uuid, text, text)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_crane_workflow_guard() from public, anon, authenticated;
revoke all on function public.forge_crane_append_only_guard() from public, anon, authenticated;
revoke all on function public.forge_crane_activity_guard() from public, anon, authenticated;
revoke all on function public.forge_cranes_guard() from public, anon, authenticated;
revoke all on function public.forge_rigging_items_guard() from public, anon, authenticated;
revoke all on function public.forge_crane_inspection_items_guard() from public, anon, authenticated;
revoke all on function public.forge_crane_company_guard() from public, anon, authenticated;
revoke all on function public.forge_crane_asset_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('cranes.view', 'cranes_rigging', 'View Cranes & Rigging', 'See cranes, inspections, defects, rigging gear, crew qualifications and lift plans. Location scope sees its own locations.', 'Cranes & Rigging', 'view', true, true, 'organization', false, false, true, 'normal', 10),
  ('cranes.inspect', 'cranes_rigging', 'Inspect Cranes & Rigging', 'Do crane shift inspections, inspect rigging gear and report defects.', 'Cranes & Rigging', 'inspect', true, true, 'organization', false, false, true, 'normal', 20),
  ('cranes.plan', 'cranes_rigging', 'Plan Lifts', 'Write lift plans and submit them for approval.', 'Cranes & Rigging', 'plan', true, true, 'organization', false, false, true, 'normal', 30),
  ('cranes.manage', 'cranes_rigging', 'Manage Cranes & Rigging', 'Add and edit cranes and rigging gear, record periodic inspections, close defects, take cranes out of service and return them, remove or destroy rigging, link incidents, and change the checklists and settings.', 'Cranes & Rigging', 'manage', true, true, 'organization', false, true, true, 'sensitive', 40),
  ('cranes.qualify', 'cranes_rigging', 'Qualify Crane Crews', 'Record crane operator, rigger and signal person certifications and evaluations; suspend and revoke qualifications.', 'Cranes & Rigging', 'qualify', true, true, 'organization', true, true, true, 'sensitive', 50),
  ('cranes.approve', 'cranes_rigging', 'Approve Lift Plans', 'Approve or send back lift plans. Critical lifts can''t be approved by their planner.', 'Cranes & Rigging', 'approve', true, true, 'organization', true, true, true, 'sensitive', 60)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    requires_confirmation = excluded.requires_confirmation, is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level,
    sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('read-only', 'cranes.view', 'organization'),
  ('standard-user', 'cranes.view', 'location'),
  ('standard-user', 'cranes.inspect', 'location'),
  ('supervisor', 'cranes.view', 'location'),
  ('supervisor', 'cranes.inspect', 'location'),
  ('supervisor', 'cranes.plan', 'location'),
  ('safety-manager', 'cranes.view', 'organization'),
  ('safety-manager', 'cranes.inspect', 'organization'),
  ('safety-manager', 'cranes.plan', 'organization'),
  ('safety-manager', 'cranes.manage', 'organization'),
  ('safety-manager', 'cranes.qualify', 'organization'),
  ('safety-manager', 'cranes.approve', 'organization'),
  ('company-admin', 'cranes.view', 'organization'),
  ('company-admin', 'cranes.inspect', 'organization'),
  ('company-admin', 'cranes.plan', 'organization'),
  ('company-admin', 'cranes.manage', 'organization'),
  ('company-admin', 'cranes.qualify', 'organization'),
  ('company-admin', 'cranes.approve', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'cranes.view', 'organization'),
  ('employee', 'cranes.view', 'location'),
  ('employee', 'cranes.inspect', 'location'),
  ('supervisor', 'cranes.view', 'location'),
  ('supervisor', 'cranes.inspect', 'location'),
  ('supervisor', 'cranes.plan', 'location'),
  ('location-administrator', 'cranes.view', 'location'),
  ('location-administrator', 'cranes.inspect', 'location'),
  ('location-administrator', 'cranes.plan', 'location'),
  ('location-administrator', 'cranes.manage', 'location'),
  ('location-administrator', 'cranes.qualify', 'location'),
  ('location-administrator', 'cranes.approve', 'location'),
  ('company-administrator', 'cranes.view', 'organization'),
  ('company-administrator', 'cranes.inspect', 'organization'),
  ('company-administrator', 'cranes.plan', 'organization'),
  ('company-administrator', 'cranes.manage', 'organization'),
  ('company-administrator', 'cranes.qualify', 'organization'),
  ('company-administrator', 'cranes.approve', 'organization'),
  ('company-owner', 'cranes.view', 'organization'),
  ('company-owner', 'cranes.inspect', 'organization'),
  ('company-owner', 'cranes.plan', 'organization'),
  ('company-owner', 'cranes.manage', 'organization'),
  ('company-owner', 'cranes.qualify', 'organization'),
  ('company-owner', 'cranes.approve', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
