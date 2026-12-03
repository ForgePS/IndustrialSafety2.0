-- Port slice 24: Warehouse Safety.
--
-- 1.0 had a generic table of titled rows (industrial_warehouse_safety_records: title, status, date, site, department,
-- person) and nothing warehouse specific. The parity matrix asks for "warehouse inspections, housekeeping, rack/storage
-- hazards, dock safety, traffic controls, CAPA and analytics". This slice builds them on these rules:
--   - Storage racks (ANSI MH16.1, RMI; OSHA 1910.176(b) secure storage): racks are recorded with their capacities, a
--     posted load plaque and anchoring; damage is graded green / amber / red after SEMA's rack inspection guidance
--     (uprights bent over a 1 m gauge: front face 5 mm, side 3 mm; amber up to twice that, red beyond), with beam
--     deflection under load limited to span/180 (ANSI MH16.1) and a residual set over span/900 graded amber. Red damage
--     takes the rack out of service until it is offloaded and repaired; amber must be repaired within a set time
--     (28 days); green is recorded and rechecked. Racks get a frequent internal inspection (30 days) and a yearly
--     expert one.
--   - Sprinkler clearance (NFPA 13): the top of storage stays at least 18 in below standard sprinkler deflectors and
--     36 in below ESFR ones.
--   - Loading docks (OSHA 1910.178(k), 1910.30(a)): a check before each trailer is loaded or unloaded: vehicle
--     restraint engaged or wheels chocked, trailer floor sound, a trailer jack under an uncoupled trailer, the dock
--     plate secured and rated for the heaviest truck and load, lights, area clear. A failed check marks the trailer
--     unsafe and can open a corrective action.
--   - Traffic (OSHA 1910.176(a) safe clearances, 1910.178(n)): zones record aisle width against the widest vehicle
--     (one-way aisles 3 ft wider, two-way aisles twice the vehicle plus 3 ft), pedestrian separation, speed limits and
--     mirrors.
--   - Housekeeping and egress (1910.22(a), 1910.37, 1910.176(c)): walkthrough checklists seeded into the Inspections
--     module (forge_warehouse_ensure_templates), whose findings already open corrective actions.
--
-- Every table changes only inside the functions below (they set forge.warehouse_workflow).

-- ---------------------------------------------------------------------------
-- Feature and menu
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('warehouse_safety', 'Warehouse Safety', 'Storage racks and rack damage, loading dock checks, traffic zones, housekeeping walkthroughs, corrective actions and trends.', 'Compliance Programs', 'module', 'enabled', true, true, true, true, false, 184)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'warehouse_safety'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.warehouse', f.id, 'menu', 'Warehouse Safety', 'Warehouse Safety', 'Racks, rack damage, dock checks, traffic zones and walkthroughs.', '/warehouse', 'warehouse', 'Compliance Programs', 184, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "warehouse.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'warehouse_safety'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

-- Corrective action sources.
insert into public.forge_lookup_options (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, v.option_key, v.label, v.description, v.sort_order, true, true
from public.forge_lookup_definitions d
cross join (values
  ('warehouse_rack_damage', 'Rack damage', 'Originated from damage recorded on a storage rack (Warehouse Safety).', 140),
  ('warehouse_dock_check', 'Dock check', 'Originated from a failed loading dock check (Warehouse Safety).', 141)
) as v(option_key, label, description, sort_order)
where d.lookup_key = 'corrective_actions.source_type'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;

-- ---------------------------------------------------------------------------
-- Settings and helpers
-- ---------------------------------------------------------------------------

create table if not exists public.forge_warehouse_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  internal_rack_days integer not null default 30 check (internal_rack_days between 7 and 90),
  expert_rack_days integer not null default 365 check (expert_rack_days between 90 and 730),
  amber_repair_days integer not null default 28 check (amber_repair_days between 1 and 90),
  sprinkler_clearance_in integer not null default 18 check (sprinkler_clearance_in between 12 and 60),
  esfr_clearance_in integer not null default 36 check (esfr_clearance_in between 18 and 60),
  reminder_days integer not null default 14 check (reminder_days between 1 and 60),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create or replace function public.forge_warehouse_settings_for(p_organization_id uuid)
returns public.forge_warehouse_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.forge_warehouse_settings;
begin
  select * into v from public.forge_warehouse_settings where organization_id = p_organization_id;
  if not found then
    v.organization_id := p_organization_id;
    v.internal_rack_days := 30;
    v.expert_rack_days := 365;
    v.amber_repair_days := 28;
    v.sprinkler_clearance_in := 18;
    v.esfr_clearance_in := 36;
    v.reminder_days := 14;
  end if;
  return v;
end;
$$;

create or replace function public.forge_warehouse_today(p_organization_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (now() at time zone coalesce((select nullif(timezone, '') from public.organizations where id = p_organization_id), 'America/Chicago'))::date;
$$;

-- Rack damage grade from a measurement (null when there is no measurement; the inspector's grade stands).
--   upright_front / upright_side: bend in mm over a 1 m gauge; limits 5 / 3 mm, amber up to twice, red beyond (SEMA).
--   beam_loaded: deflection in mm under load; over span/180 is red (overloaded or damaged; ANSI MH16.1 design limit).
--   beam_residual: set in mm after unloading; over span/900 (20% of the design deflection) is amber.
create or replace function public.forge_warehouse_damage_grade(p_kind text, p_mm numeric, p_span_mm numeric)
returns text
language sql
immutable
as $$
  select case
    when p_mm is null or p_mm < 0 then null
    when p_kind = 'upright_front' then case when p_mm <= 5 then 'green' when p_mm <= 10 then 'amber' else 'red' end
    when p_kind = 'upright_side' then case when p_mm <= 3 then 'green' when p_mm <= 6 then 'amber' else 'red' end
    when p_kind = 'beam_loaded' and p_span_mm > 0 then case when p_mm <= p_span_mm / 180 then 'green' else 'red' end
    when p_kind = 'beam_residual' and p_span_mm > 0 then case when p_mm <= p_span_mm / 900 then 'green' else 'amber' end
    else null
  end;
$$;

-- Aisle width needed for the widest vehicle: one-way +36 in, two-way 2x +36 in.
create or replace function public.forge_warehouse_aisle_needed(p_traffic text, p_widest_in numeric)
returns numeric
language sql
immutable
as $$
  select case
    when p_widest_in is null or p_widest_in <= 0 or p_traffic not in ('one_way','two_way') then null
    when p_traffic = 'one_way' then p_widest_in + 36
    else p_widest_in * 2 + 36
  end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.forge_warehouse_zones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  zone_type text not null default 'racking' check (zone_type in ('racking','bulk_storage','dock','staging','aisle','battery_charging','mezzanine','cold_storage','yard','other')),
  -- Storage
  max_stack_height_in numeric check (max_stack_height_in > 0 and max_stack_height_in <= 1800),
  sprinkler_type text not null default 'standard' check (sprinkler_type in ('standard','esfr','in_rack','none')),
  sprinkler_deflector_in numeric check (sprinkler_deflector_in > 0 and sprinkler_deflector_in <= 2400),
  floor_load_psf numeric check (floor_load_psf > 0 and floor_load_psf <= 10000),
  load_rating_posted boolean not null default false,
  -- Traffic
  traffic text not null default 'none' check (traffic in ('none','one_way','two_way')),
  aisle_width_in numeric check (aisle_width_in > 0 and aisle_width_in <= 1200),
  widest_vehicle_in numeric check (widest_vehicle_in > 0 and widest_vehicle_in <= 400),
  pedestrian_separation text not null default 'none' check (pedestrian_separation in ('none','marked','barrier','pedestrian_free')),
  speed_limit_mph numeric check (speed_limit_mph > 0 and speed_limit_mph <= 25),
  mirrors_at_intersections boolean not null default false,
  notes text check (notes is null or char_length(notes) <= 4000),
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_warehouse_zones_name_idx on public.forge_warehouse_zones (location_id, lower(btrim(name))) where archived_at is null;

create table if not exists public.forge_warehouse_racks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rack_number text not null,
  location_id uuid not null references public.locations(id) on delete restrict,
  zone_id uuid references public.forge_warehouse_zones(id) on delete set null,
  label text not null check (char_length(btrim(label)) between 1 and 120),
  rack_type text not null default 'selective' check (rack_type in ('selective','drive_in','push_back','pallet_flow','carton_flow','cantilever','mezzanine','other')),
  manufacturer text check (manufacturer is null or char_length(manufacturer) <= 200),
  bays integer check (bays between 1 and 1000),
  levels integer check (levels between 1 and 50),
  beam_capacity_lb numeric check (beam_capacity_lb > 0 and beam_capacity_lb <= 100000),
  bay_capacity_lb numeric check (bay_capacity_lb > 0 and bay_capacity_lb <= 500000),
  top_of_storage_in numeric check (top_of_storage_in > 0 and top_of_storage_in <= 1800),
  flue_space_in numeric check (flue_space_in >= 0 and flue_space_in <= 48),
  load_plaque_posted boolean not null default false,
  anchored boolean not null default false,
  column_protection boolean not null default false,
  end_of_aisle_guards boolean not null default false,
  installed_on date,
  last_internal_on date,
  last_expert_on date,
  status text not null default 'in_service' check (status in ('in_service','restricted','out_of_service','removed')),
  removed_note text,
  notes text check (notes is null or char_length(notes) <= 4000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, rack_number)
);

create index if not exists forge_warehouse_racks_location_idx on public.forge_warehouse_racks (organization_id, location_id, status);

create table if not exists public.forge_warehouse_rack_inspections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rack_id uuid not null references public.forge_warehouse_racks(id) on delete cascade,
  kind text not null check (kind in ('internal','expert')),
  inspected_on date not null,
  inspector_user_id uuid references auth.users(id) on delete set null,
  inspector_name text check (inspector_name is null or char_length(inspector_name) <= 200),
  -- { item_key: 'yes' | 'no' | 'na' }, keys from WAREHOUSE_RACK_CHECKLIST in src/lib/forgeWarehouseRules.ts
  checklist jsonb not null default '{}'::jsonb check (jsonb_typeof(checklist) = 'object'),
  result text not null check (result in ('no_damage','damage_found')),
  notes text check (notes is null or char_length(notes) <= 4000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists forge_warehouse_rack_inspections_idx on public.forge_warehouse_rack_inspections (rack_id, inspected_on desc);

create table if not exists public.forge_warehouse_rack_damage (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rack_id uuid not null references public.forge_warehouse_racks(id) on delete cascade,
  inspection_id uuid references public.forge_warehouse_rack_inspections(id) on delete set null,
  bay text check (bay is null or char_length(bay) <= 40),
  level text check (level is null or char_length(level) <= 40),
  component text not null check (component in ('upright','beam','brace','base_plate','anchor','beam_connector','safety_lock','decking','column_protector','other')),
  measurement_kind text not null default 'none' check (measurement_kind in ('none','upright_front','upright_side','beam_loaded','beam_residual')),
  measurement_mm numeric check (measurement_mm >= 0 and measurement_mm <= 1000),
  span_mm numeric check (span_mm > 0 and span_mm <= 10000),
  severity text not null check (severity in ('green','amber','red')),
  description text not null check (char_length(btrim(description)) between 1 and 2000),
  photo_paths text[] not null default '{}',
  reported_via text not null default 'inspection' check (reported_via in ('inspection','report','qr')),
  reported_by_user_id uuid references auth.users(id) on delete set null,
  reporter_name text check (reporter_name is null or char_length(reporter_name) <= 200),
  reported_on date not null,
  repair_due_on date,
  status text not null default 'open' check (status in ('open','repaired','accepted')),
  offloaded_at timestamptz,
  offloaded_by uuid references auth.users(id) on delete set null,
  offload_note text,
  repaired_at timestamptz,
  repaired_by uuid references auth.users(id) on delete set null,
  repair_note text,
  capa_id uuid unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_warehouse_rack_damage_open_idx on public.forge_warehouse_rack_damage (organization_id, status, severity) where status = 'open';
create index if not exists forge_warehouse_rack_damage_rack_idx on public.forge_warehouse_rack_damage (rack_id, created_at desc);

create table if not exists public.forge_warehouse_docks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete restrict,
  zone_id uuid references public.forge_warehouse_zones(id) on delete set null,
  door_number text not null check (char_length(btrim(door_number)) between 1 and 40),
  leveler_type text not null default 'hydraulic' check (leveler_type in ('none','mechanical','hydraulic','air_powered','edge_of_dock','portable_plate')),
  plate_capacity_lb numeric check (plate_capacity_lb > 0 and plate_capacity_lb <= 200000),
  restraint text not null default 'wheel_chocks' check (restraint in ('vehicle_restraint','wheel_chocks','both')),
  has_lights boolean not null default true,
  has_signal_light boolean not null default false,
  status text not null default 'in_service' check (status in ('in_service','out_of_service')),
  notes text check (notes is null or char_length(notes) <= 4000),
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_warehouse_docks_door_idx on public.forge_warehouse_docks (location_id, lower(btrim(door_number))) where archived_at is null;

create table if not exists public.forge_warehouse_dock_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  dock_id uuid not null references public.forge_warehouse_docks(id) on delete cascade,
  check_number text not null,
  checked_at timestamptz not null default now(),
  checked_by_user_id uuid references auth.users(id) on delete set null,
  operation text not null check (operation in ('loading','unloading','live_load','drop_trailer')),
  carrier text check (carrier is null or char_length(carrier) <= 200),
  trailer_number text not null check (char_length(btrim(trailer_number)) between 1 and 60),
  tractor_attached boolean not null default true,
  -- Forklift plus its heaviest load, to compare with the dock plate's rating.
  heaviest_load_lb numeric check (heaviest_load_lb > 0 and heaviest_load_lb <= 200000),
  answers jsonb not null default '{}'::jsonb check (jsonb_typeof(answers) = 'object'),
  result text not null check (result in ('safe','unsafe')),
  problems text[] not null default '{}',
  notes text check (notes is null or char_length(notes) <= 4000),
  released_at timestamptz,
  released_by uuid references auth.users(id) on delete set null,
  capa_id uuid unique,
  created_at timestamptz not null default now(),
  unique (organization_id, check_number)
);

create index if not exists forge_warehouse_dock_checks_idx on public.forge_warehouse_dock_checks (dock_id, checked_at desc);
create index if not exists forge_warehouse_dock_checks_org_idx on public.forge_warehouse_dock_checks (organization_id, checked_at desc);

create table if not exists public.forge_warehouse_activity (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  subject_kind text not null check (subject_kind in ('zone','rack','damage','dock','dock_check')),
  subject_id uuid not null,
  rack_id uuid,
  action text not null,
  message text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists forge_warehouse_activity_idx on public.forge_warehouse_activity (organization_id, subject_kind, subject_id, created_at desc);
create index if not exists forge_warehouse_activity_rack_idx on public.forge_warehouse_activity (rack_id, created_at desc) where rack_id is not null;

create table if not exists public.forge_warehouse_notice_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  subject_kind text not null check (subject_kind in ('rack_internal','rack_expert','rack_damage','dock_unsafe')),
  subject_id uuid not null,
  stage text not null check (stage in ('due_soon','overdue','open')),
  due_on date,
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  notification_event_id uuid,
  sent_at timestamptz not null default now(),
  unique nulls not distinct (organization_id, subject_kind, subject_id, stage, due_on, recipient_user_id)
);

create or replace function public.forge_warehouse_log(p_organization_id uuid, p_kind text, p_subject uuid, p_rack uuid, p_action text, p_message text, p_actor uuid, p_metadata jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_warehouse_activity (organization_id, subject_kind, subject_id, rack_id, action, message, actor_user_id, metadata)
  values (p_organization_id, p_kind, p_subject, p_rack, p_action, p_message, p_actor, coalesce(p_metadata, '{}'::jsonb));
$$;

-- A rack's status follows its open damage: red -> out of service, amber -> restricted.
create or replace function public.forge_warehouse_rack_refresh(p_rack_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_next text;
begin
  select status into v_status from public.forge_warehouse_racks where id = p_rack_id;
  if v_status is null or v_status = 'removed' then
    return v_status;
  end if;
  select case
    when bool_or(severity = 'red') then 'out_of_service'
    when bool_or(severity = 'amber') then 'restricted'
    else 'in_service' end
  into v_next
  from public.forge_warehouse_rack_damage where rack_id = p_rack_id and status = 'open';
  v_next := coalesce(v_next, 'in_service');
  if v_next <> v_status then
    update public.forge_warehouse_racks set status = v_next, updated_at = now() where id = p_rack_id;
  end if;
  return v_next;
end;
$$;

-- ---------------------------------------------------------------------------
-- Checks
-- ---------------------------------------------------------------------------

-- Problems with a zone's layout (traffic, sprinkler clearance, mezzanine rating).
create or replace function public.forge_warehouse_zone_problems(p_organization_id uuid, p_zone_id uuid default null)
returns table (zone_id uuid, location_id uuid, code text, message text)
language sql
stable
security definer
set search_path = public
as $$
  with s as (select * from public.forge_warehouse_settings_for(p_organization_id)),
  z as (
    select * from public.forge_warehouse_zones
    where organization_id = p_organization_id and archived_at is null and (p_zone_id is null or id = p_zone_id)
  )
  select z.id, z.location_id, p.code, p.message
  from z cross join s
  cross join lateral (
    select 'aisle_width'::text as code,
      'Aisle is ' || trim(to_char(z.aisle_width_in, 'FM999990.##')) || ' in wide; ' || replace(z.traffic, '_', '-') || ' traffic with a '
        || trim(to_char(z.widest_vehicle_in, 'FM999990.##')) || ' in vehicle needs ' || trim(to_char(public.forge_warehouse_aisle_needed(z.traffic, z.widest_vehicle_in), 'FM999990.##')) || ' in.' as message
    where z.aisle_width_in < public.forge_warehouse_aisle_needed(z.traffic, z.widest_vehicle_in)
    union all
    select 'pedestrian_separation', 'Vehicles share this zone with people but there are no marked walkways or barriers.'
    where z.traffic <> 'none' and z.pedestrian_separation = 'none'
    union all
    select 'speed_limit', 'No speed limit is set for vehicle traffic.'
    where z.traffic <> 'none' and z.speed_limit_mph is null
    union all
    select 'mirrors', 'Two-way traffic without mirrors at intersections.'
    where z.traffic = 'two_way' and not z.mirrors_at_intersections
    union all
    select 'sprinkler_clearance',
      'Storage up to ' || trim(to_char(z.max_stack_height_in, 'FM999990.##')) || ' in leaves '
        || trim(to_char(z.sprinkler_deflector_in - z.max_stack_height_in, 'FM999990.##')) || ' in below the sprinklers; at least '
        || case when z.sprinkler_type = 'esfr' then s.esfr_clearance_in else s.sprinkler_clearance_in end || ' in is needed.'
    where z.sprinkler_type in ('standard','esfr','in_rack') and z.max_stack_height_in is not null and z.sprinkler_deflector_in is not null
      and z.sprinkler_deflector_in - z.max_stack_height_in < case when z.sprinkler_type = 'esfr' then s.esfr_clearance_in else s.sprinkler_clearance_in end
    union all
    select 'load_rating', 'The mezzanine has no posted load rating.'
    where z.zone_type = 'mezzanine' and not z.load_rating_posted
  ) p;
$$;

-- Each rack's standing: inspection due dates and its problems.
create or replace function public.forge_warehouse_rack_standing(p_organization_id uuid, p_rack_id uuid default null)
returns table (rack_id uuid, location_id uuid, status text, internal_due_on date, expert_due_on date, open_red integer, open_amber integer,
  amber_overdue integer, red_not_offloaded integer, problems text[])
language sql
stable
security definer
set search_path = public
as $$
  with s as (select * from public.forge_warehouse_settings_for(p_organization_id)),
  t as (select public.forge_warehouse_today(p_organization_id) as today),
  r as (
    select * from public.forge_warehouse_racks
    where organization_id = p_organization_id and status <> 'removed' and (p_rack_id is null or id = p_rack_id)
  ),
  d as (
    select rack_id,
      count(*) filter (where severity = 'red')::integer as red,
      count(*) filter (where severity = 'amber')::integer as amber,
      count(*) filter (where severity = 'amber' and repair_due_on < (select today from t))::integer as amber_late,
      count(*) filter (where severity = 'red' and offloaded_at is null)::integer as red_loaded
    from public.forge_warehouse_rack_damage
    where organization_id = p_organization_id and status = 'open'
    group by rack_id
  ),
  base as (
    select r.*, coalesce(d.red, 0) as red, coalesce(d.amber, 0) as amber, coalesce(d.amber_late, 0) as amber_late, coalesce(d.red_loaded, 0) as red_loaded,
      (coalesce(r.last_internal_on, r.installed_on, r.created_at::date) + s.internal_rack_days) as internal_due,
      (coalesce(r.last_expert_on, r.installed_on, r.created_at::date) + s.expert_rack_days) as expert_due,
      z.sprinkler_type, z.sprinkler_deflector_in,
      case when z.sprinkler_type = 'esfr' then s.esfr_clearance_in else s.sprinkler_clearance_in end as clearance_needed,
      (select today from t) as today
    from r cross join s
    left join d on d.rack_id = r.id
    left join public.forge_warehouse_zones z on z.id = r.zone_id
  )
  select b.id, b.location_id, b.status, b.internal_due, b.expert_due, b.red, b.amber, b.amber_late, b.red_loaded,
    array_remove(array[
      case when b.red_loaded > 0 then b.red_loaded || ' red damage ' || case when b.red_loaded = 1 then 'item' else 'items' end || ' not offloaded. Offload the rack now.' end,
      case when b.red > 0 and b.red_loaded = 0 then 'Out of service until red damage is repaired.' end,
      case when b.amber_late > 0 then b.amber_late || ' amber damage ' || case when b.amber_late = 1 then 'item is' else 'items are' end || ' past the repair date. Offload until repaired.' end,
      case when not b.load_plaque_posted then 'No load capacity plaque posted.' end,
      case when not b.anchored and b.rack_type not in ('cantilever','carton_flow') then 'Uprights are not anchored to the floor.' end,
      case when b.beam_capacity_lb is null and b.rack_type not in ('cantilever','mezzanine') then 'Beam capacity is not recorded.' end,
      case when b.internal_due < b.today then 'Internal inspection overdue since ' || to_char(b.internal_due, 'YYYY-MM-DD') || '.' end,
      case when b.expert_due < b.today then 'Expert inspection overdue since ' || to_char(b.expert_due, 'YYYY-MM-DD') || '.' end,
      case when b.flue_space_in is not null and b.flue_space_in < 3 and b.rack_type in ('selective','push_back','pallet_flow','drive_in') then 'Flue space is under 3 in.' end,
      case when b.top_of_storage_in is not null and b.sprinkler_deflector_in is not null and b.sprinkler_type <> 'none'
             and b.sprinkler_deflector_in - b.top_of_storage_in < b.clearance_needed
        then 'Top of storage is ' || trim(to_char(b.sprinkler_deflector_in - b.top_of_storage_in, 'FM999990.##')) || ' in below the sprinklers; at least ' || b.clearance_needed || ' in is needed.' end
    ], null)
  from base b;
$$;

-- ---------------------------------------------------------------------------
-- Housekeeping and traffic walkthroughs (Inspections module templates)
-- ---------------------------------------------------------------------------

create or replace function public.forge_warehouse_ensure_templates(p_organization_id uuid, p_actor_user_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_added integer := 0;
  v_template uuid;
  t record;
begin
  for t in
    select * from (values
      ('warehouse_housekeeping', 'Warehouse Housekeeping & Egress Walkthrough', 'Weekly walkthrough of housekeeping, storage and exits (OSHA 1910.22, 1910.37, 1910.176).'),
      ('warehouse_traffic', 'Warehouse Traffic & Pedestrian Safety', 'Monthly check of traffic controls, walkways and powered truck operation (OSHA 1910.176(a), 1910.178).')
    ) as x(template_key, name, description)
  loop
    select id into v_template from public.forge_inspection_templates where organization_id = p_organization_id and template_key = t.template_key;
    if v_template is null then
      insert into public.forge_inspection_templates (organization_id, template_key, name, description, inspection_type, version, is_active, settings, created_by, updated_by)
      values (p_organization_id, t.template_key, t.name, t.description, 'warehouse', 1, true, jsonb_build_object('source', 'warehouse_safety'), p_actor_user_id, p_actor_user_id)
      returning id into v_template;
      v_added := v_added + 1;

      insert into public.forge_inspection_template_items (organization_id, template_id, item_key, section_key, section_label, prompt, guidance, response_type, sort_order, is_required, finding_on)
      select p_organization_id, v_template, i.item_key, i.section_key, i.section_label, i.prompt, i.guidance, 'pass_fail_na', i.sort_order, true, array['fail']
      from (values
        ('warehouse_housekeeping', 'floors_clear', 'housekeeping', 'Housekeeping', 'Floors and aisles are clean, dry and free of debris, shrink wrap, pallets and spills.', '1910.22(a)(1)-(3)', 10),
        ('warehouse_housekeeping', 'aisles_marked', 'housekeeping', 'Housekeeping', 'Aisles and passageways are kept clear and marked.', '1910.176(a), 1910.22(b)', 20),
        ('warehouse_housekeeping', 'trip_hazards', 'housekeeping', 'Housekeeping', 'No cords, hoses, damaged floor or holes create a trip hazard.', '1910.22(d)', 30),
        ('warehouse_housekeeping', 'stacking_secure', 'storage', 'Storage', 'Stacks are stable, blocked or interlocked and limited in height.', '1910.176(b)', 40),
        ('warehouse_housekeeping', 'storage_no_hazard', 'storage', 'Storage', 'Storage areas are free of materials that create tripping, fire, explosion or pest hazards.', '1910.176(c)', 50),
        ('warehouse_housekeeping', 'loads_in_rack', 'storage', 'Storage', 'Pallets sit square on beams with no overhang beyond the rack, and no damaged pallets are in the rack.', 'ANSI MH16.1', 60),
        ('warehouse_housekeeping', 'sprinkler_clearance', 'fire', 'Fire protection', 'Storage stays at least 18 in below sprinkler deflectors (36 in for ESFR).', 'NFPA 13', 70),
        ('warehouse_housekeeping', 'extinguishers', 'fire', 'Fire protection', 'Fire extinguishers are mounted, visible, unobstructed and inspected this month.', '1910.157(c), (e)', 80),
        ('warehouse_housekeeping', 'exits_clear', 'egress', 'Exits', 'Exit routes and doors are unobstructed, unlocked from the inside and at least 28 in wide.', '1910.37(a)(3), 1910.36(e), (g)', 90),
        ('warehouse_housekeeping', 'exit_signs', 'egress', 'Exits', 'Exit signs are lit and visible; doors that aren''t exits are marked.', '1910.37(b)', 100),
        ('warehouse_housekeeping', 'electrical_panels', 'egress', 'Exits', 'Electrical panels have 36 in of clear working space.', '1910.303(g)(1)', 110),
        ('warehouse_housekeeping', 'battery_area', 'charging', 'Battery charging', 'Battery charging area: ventilation, eyewash, no smoking sign, spill kit and truck brakes set while charging.', '1910.178(g), 1910.151(c)', 120),
        ('warehouse_traffic', 'walkways_marked', 'pedestrians', 'Pedestrians', 'Pedestrian walkways are marked, separated from truck aisles and kept clear.', '1910.176(a)', 10),
        ('warehouse_traffic', 'crossings', 'pedestrians', 'Pedestrians', 'Crossings and blind corners have mirrors, signs or warning lights.', '1910.178(n)(4)', 20),
        ('warehouse_traffic', 'speed', 'trucks', 'Powered trucks', 'Trucks keep to the posted speed limit and slow at intersections.', '1910.178(n)(8)', 30),
        ('warehouse_traffic', 'horn', 'trucks', 'Powered trucks', 'Drivers sound the horn at cross aisles and blind spots and look in the direction of travel.', '1910.178(n)(4), (6)', 40),
        ('warehouse_traffic', 'loads_low', 'trucks', 'Powered trucks', 'Loads are carried low and tilted back; no riders and no one under raised forks.', '1910.178(m)(1)-(3), (o)', 50),
        ('warehouse_traffic', 'parking', 'trucks', 'Powered trucks', 'Unattended trucks have forks lowered, controls neutral, brakes set and are not blocking exits or aisles.', '1910.178(m)(5)', 60),
        ('warehouse_traffic', 'operators_trained', 'trucks', 'Powered trucks', 'Everyone driving a truck has a current operator evaluation.', '1910.178(l)', 70),
        ('warehouse_traffic', 'dock_edges', 'docks', 'Docks', 'Dock edges are marked; doors are closed or guarded when no trailer is present.', '1910.28(b)(10)', 80),
        ('warehouse_traffic', 'trailers_secured', 'docks', 'Docks', 'Trailers being loaded have restraints engaged or wheels chocked, and a jack under uncoupled trailers.', '1910.178(k)(1), (3)', 90),
        ('warehouse_traffic', 'dock_plates', 'docks', 'Docks', 'Dock plates are secured, rated for the load and in good condition.', '1910.30(a)', 100)
      ) as i(template_key, item_key, section_key, section_label, prompt, guidance, sort_order)
      where i.template_key = t.template_key;
    end if;
    v_template := null;
  end loop;
  return v_added;
end;
$$;

-- ---------------------------------------------------------------------------
-- Workflow functions
-- ---------------------------------------------------------------------------

create or replace function public.forge_warehouse_location_ok(p_organization_id uuid, p_location_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.locations where id = p_location_id and organization_id = p_organization_id);
$$;

create or replace function public.forge_warehouse_zone_save(p_organization_id uuid, p_actor_user_id uuid, p_zone_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_zone_id;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_old public.forge_warehouse_zones;
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  if v_location is null or not public.forge_warehouse_location_ok(p_organization_id, v_location) then
    raise exception 'Choose the location.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_data->>'name', '')), '') is null then
    raise exception 'Name the zone.' using errcode = '22023';
  end if;
  if coalesce(p_data->>'traffic', 'none') <> 'none' and nullif(p_data->>'aisle_width_in', '') is not null and nullif(p_data->>'widest_vehicle_in', '') is null then
    raise exception 'Give the widest vehicle that uses the aisle, to check its width.' using errcode = '22023';
  end if;
  if v_id is null then
    insert into public.forge_warehouse_zones (organization_id, location_id, name, zone_type, max_stack_height_in, sprinkler_type, sprinkler_deflector_in,
      floor_load_psf, load_rating_posted, traffic, aisle_width_in, widest_vehicle_in, pedestrian_separation, speed_limit_mph, mirrors_at_intersections, notes, created_by, updated_by)
    values (p_organization_id, v_location, btrim(p_data->>'name'), coalesce(nullif(p_data->>'zone_type', ''), 'racking'),
      nullif(p_data->>'max_stack_height_in', '')::numeric, coalesce(nullif(p_data->>'sprinkler_type', ''), 'standard'), nullif(p_data->>'sprinkler_deflector_in', '')::numeric,
      nullif(p_data->>'floor_load_psf', '')::numeric, coalesce((p_data->>'load_rating_posted')::boolean, false),
      coalesce(nullif(p_data->>'traffic', ''), 'none'), nullif(p_data->>'aisle_width_in', '')::numeric, nullif(p_data->>'widest_vehicle_in', '')::numeric,
      coalesce(nullif(p_data->>'pedestrian_separation', ''), 'none'), nullif(p_data->>'speed_limit_mph', '')::numeric,
      coalesce((p_data->>'mirrors_at_intersections')::boolean, false), nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_warehouse_log(p_organization_id, 'zone', v_id, null, 'created', 'Zone added: ' || btrim(p_data->>'name'), p_actor_user_id);
  else
    select * into v_old from public.forge_warehouse_zones where id = v_id and organization_id = p_organization_id and archived_at is null for update;
    if not found then
      raise exception 'Zone not found.' using errcode = 'P0002';
    end if;
    if v_old.location_id <> v_location and exists (select 1 from public.forge_warehouse_racks where zone_id = v_id and status <> 'removed') then
      raise exception 'Racks are recorded in this zone; it can''t move to another location.' using errcode = '22023';
    end if;
    update public.forge_warehouse_zones set location_id = v_location, name = btrim(p_data->>'name'), zone_type = coalesce(nullif(p_data->>'zone_type', ''), 'racking'),
      max_stack_height_in = nullif(p_data->>'max_stack_height_in', '')::numeric, sprinkler_type = coalesce(nullif(p_data->>'sprinkler_type', ''), 'standard'),
      sprinkler_deflector_in = nullif(p_data->>'sprinkler_deflector_in', '')::numeric, floor_load_psf = nullif(p_data->>'floor_load_psf', '')::numeric,
      load_rating_posted = coalesce((p_data->>'load_rating_posted')::boolean, false), traffic = coalesce(nullif(p_data->>'traffic', ''), 'none'),
      aisle_width_in = nullif(p_data->>'aisle_width_in', '')::numeric, widest_vehicle_in = nullif(p_data->>'widest_vehicle_in', '')::numeric,
      pedestrian_separation = coalesce(nullif(p_data->>'pedestrian_separation', ''), 'none'), speed_limit_mph = nullif(p_data->>'speed_limit_mph', '')::numeric,
      mirrors_at_intersections = coalesce((p_data->>'mirrors_at_intersections')::boolean, false), notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''),
      updated_by = p_actor_user_id, updated_at = now()
    where id = v_id;
    perform public.forge_warehouse_log(p_organization_id, 'zone', v_id, null, 'updated', 'Zone updated', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

create or replace function public.forge_warehouse_zone_archive(p_organization_id uuid, p_actor_user_id uuid, p_zone_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  if exists (select 1 from public.forge_warehouse_racks where zone_id = p_zone_id and status <> 'removed')
     or exists (select 1 from public.forge_warehouse_docks where zone_id = p_zone_id and archived_at is null) then
    raise exception 'Move or remove the racks and docks in this zone first.' using errcode = '22023';
  end if;
  update public.forge_warehouse_zones set archived_at = now(), updated_by = p_actor_user_id, updated_at = now()
  where id = p_zone_id and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'Zone not found.' using errcode = 'P0002';
  end if;
  perform public.forge_warehouse_log(p_organization_id, 'zone', p_zone_id, null, 'archived', 'Zone removed', p_actor_user_id);
end;
$$;

create or replace function public.forge_warehouse_rack_save(p_organization_id uuid, p_actor_user_id uuid, p_rack_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_rack_id;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_zone uuid := nullif(p_data->>'zone_id', '')::uuid;
  v_number text;
  v_old public.forge_warehouse_racks;
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  if v_location is null or not public.forge_warehouse_location_ok(p_organization_id, v_location) then
    raise exception 'Choose the location.' using errcode = '22023';
  end if;
  if v_zone is not null and not exists (select 1 from public.forge_warehouse_zones where id = v_zone and organization_id = p_organization_id and location_id = v_location and archived_at is null) then
    raise exception 'That zone isn''t at this location.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_data->>'label', '')), '') is null then
    raise exception 'Say where the rack is (for example Aisle 4, Row A).' using errcode = '22023';
  end if;
  if nullif(p_data->>'bay_capacity_lb', '') is not null and nullif(p_data->>'beam_capacity_lb', '') is not null
     and (p_data->>'bay_capacity_lb')::numeric < (p_data->>'beam_capacity_lb')::numeric then
    raise exception 'The bay capacity can''t be less than one beam level''s capacity.' using errcode = '22023';
  end if;
  if nullif(p_data->>'last_internal_on', '')::date > public.forge_warehouse_today(p_organization_id)
     or nullif(p_data->>'last_expert_on', '')::date > public.forge_warehouse_today(p_organization_id) then
    raise exception 'Inspection dates can''t be in the future.' using errcode = '22023';
  end if;

  if v_id is null then
    perform pg_advisory_xact_lock(hashtext('forge_warehouse_rack_number:' || p_organization_id::text));
    select 'RK-' || lpad((coalesce(max(substring(rack_number from 4)::integer), 0) + 1)::text, 4, '0') into v_number
    from public.forge_warehouse_racks where organization_id = p_organization_id and rack_number ~ '^RK-[0-9]+$';
    insert into public.forge_warehouse_racks (organization_id, rack_number, location_id, zone_id, label, rack_type, manufacturer, bays, levels,
      beam_capacity_lb, bay_capacity_lb, top_of_storage_in, flue_space_in, load_plaque_posted, anchored, column_protection, end_of_aisle_guards,
      installed_on, last_internal_on, last_expert_on, notes, created_by, updated_by)
    values (p_organization_id, v_number, v_location, v_zone, btrim(p_data->>'label'), coalesce(nullif(p_data->>'rack_type', ''), 'selective'),
      nullif(btrim(coalesce(p_data->>'manufacturer', '')), ''), nullif(p_data->>'bays', '')::integer, nullif(p_data->>'levels', '')::integer,
      nullif(p_data->>'beam_capacity_lb', '')::numeric, nullif(p_data->>'bay_capacity_lb', '')::numeric, nullif(p_data->>'top_of_storage_in', '')::numeric,
      nullif(p_data->>'flue_space_in', '')::numeric, coalesce((p_data->>'load_plaque_posted')::boolean, false), coalesce((p_data->>'anchored')::boolean, false),
      coalesce((p_data->>'column_protection')::boolean, false), coalesce((p_data->>'end_of_aisle_guards')::boolean, false),
      nullif(p_data->>'installed_on', '')::date, nullif(p_data->>'last_internal_on', '')::date, nullif(p_data->>'last_expert_on', '')::date,
      nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_warehouse_log(p_organization_id, 'rack', v_id, v_id, 'created', 'Rack ' || v_number || ' added', p_actor_user_id);
  else
    select * into v_old from public.forge_warehouse_racks where id = v_id and organization_id = p_organization_id for update;
    if not found or v_old.status = 'removed' then
      raise exception 'Rack not found.' using errcode = 'P0002';
    end if;
    update public.forge_warehouse_racks set location_id = v_location, zone_id = v_zone, label = btrim(p_data->>'label'),
      rack_type = coalesce(nullif(p_data->>'rack_type', ''), 'selective'), manufacturer = nullif(btrim(coalesce(p_data->>'manufacturer', '')), ''),
      bays = nullif(p_data->>'bays', '')::integer, levels = nullif(p_data->>'levels', '')::integer,
      beam_capacity_lb = nullif(p_data->>'beam_capacity_lb', '')::numeric, bay_capacity_lb = nullif(p_data->>'bay_capacity_lb', '')::numeric,
      top_of_storage_in = nullif(p_data->>'top_of_storage_in', '')::numeric, flue_space_in = nullif(p_data->>'flue_space_in', '')::numeric,
      load_plaque_posted = coalesce((p_data->>'load_plaque_posted')::boolean, false), anchored = coalesce((p_data->>'anchored')::boolean, false),
      column_protection = coalesce((p_data->>'column_protection')::boolean, false), end_of_aisle_guards = coalesce((p_data->>'end_of_aisle_guards')::boolean, false),
      installed_on = nullif(p_data->>'installed_on', '')::date,
      last_internal_on = greatest(v_old.last_internal_on, nullif(p_data->>'last_internal_on', '')::date),
      last_expert_on = greatest(v_old.last_expert_on, nullif(p_data->>'last_expert_on', '')::date),
      notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''), updated_by = p_actor_user_id, updated_at = now()
    where id = v_id;
    perform public.forge_warehouse_log(p_organization_id, 'rack', v_id, v_id, 'updated', 'Rack updated', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

create or replace function public.forge_warehouse_rack_remove(p_organization_id uuid, p_actor_user_id uuid, p_rack_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  if v_note is null then
    raise exception 'Say why the rack is removed (for example dismantled or relocated).' using errcode = '22023';
  end if;
  update public.forge_warehouse_racks set status = 'removed', removed_note = v_note, updated_by = p_actor_user_id, updated_at = now()
  where id = p_rack_id and organization_id = p_organization_id and status <> 'removed';
  if not found then
    raise exception 'Rack not found.' using errcode = 'P0002';
  end if;
  perform public.forge_warehouse_log(p_organization_id, 'rack', p_rack_id, p_rack_id, 'removed', 'Rack removed: ' || v_note, p_actor_user_id);
end;
$$;

-- Insert one damage row (shared by inspections and reports). Returns its id.
create or replace function public.forge_warehouse_add_damage(p_organization_id uuid, p_actor_user_id uuid, p_rack_id uuid, p_inspection_id uuid, p_via text, p_reported_on date, p_item jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_warehouse_settings := public.forge_warehouse_settings_for(p_organization_id);
  v_kind text := coalesce(nullif(p_item->>'measurement_kind', ''), 'none');
  v_mm numeric := nullif(p_item->>'measurement_mm', '')::numeric;
  v_span numeric := nullif(p_item->>'span_mm', '')::numeric;
  v_measured text;
  v_severity text := nullif(p_item->>'severity', '');
  v_id uuid;
begin
  if v_kind <> 'none' and v_mm is null then
    raise exception 'Give the measurement in mm.' using errcode = '22023';
  end if;
  if v_kind in ('beam_loaded','beam_residual') and v_span is null then
    raise exception 'Give the beam span in mm to grade its deflection.' using errcode = '22023';
  end if;
  v_measured := public.forge_warehouse_damage_grade(v_kind, v_mm, v_span);
  -- A measurement sets the grade; the inspector may only grade it worse, never better.
  if v_measured is not null then
    v_severity := case
      when v_severity = 'red' or v_measured = 'red' then 'red'
      when v_severity = 'amber' or v_measured = 'amber' then 'amber'
      else 'green' end;
  end if;
  if v_severity is null or v_severity not in ('green','amber','red') then
    raise exception 'Grade the damage green, amber or red.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_item->>'description', '')), '') is null then
    raise exception 'Describe the damage.' using errcode = '22023';
  end if;
  insert into public.forge_warehouse_rack_damage (organization_id, rack_id, inspection_id, bay, level, component, measurement_kind, measurement_mm, span_mm,
    severity, description, photo_paths, reported_via, reported_by_user_id, reporter_name, reported_on, repair_due_on, status)
  values (p_organization_id, p_rack_id, p_inspection_id, nullif(btrim(coalesce(p_item->>'bay', '')), ''), nullif(btrim(coalesce(p_item->>'level', '')), ''),
    coalesce(nullif(p_item->>'component', ''), 'other'), v_kind, v_mm, v_span, v_severity, btrim(p_item->>'description'),
    coalesce(array(select jsonb_array_elements_text(coalesce(p_item->'photo_paths', '[]'::jsonb))), '{}'),
    p_via, p_actor_user_id, nullif(btrim(coalesce(p_item->>'reporter_name', '')), ''), p_reported_on,
    case v_severity when 'red' then p_reported_on when 'amber' then p_reported_on + v_settings.amber_repair_days end,
    case when v_severity = 'green' then 'accepted' else 'open' end)
  returning id into v_id;
  if exists (select 1 from unnest(coalesce(array(select jsonb_array_elements_text(coalesce(p_item->'photo_paths', '[]'::jsonb))), '{}')) as p(path)
             where p.path not like p_organization_id::text || '/%') then
    raise exception 'That photo doesn''t belong to this company.' using errcode = '22023';
  end if;
  perform public.forge_warehouse_log(p_organization_id, 'damage', v_id, p_rack_id, 'reported',
    initcap(v_severity) || ' damage: ' || replace(coalesce(nullif(p_item->>'component', ''), 'other'), '_', ' ')
      || coalesce(' at bay ' || nullif(btrim(coalesce(p_item->>'bay', '')), ''), '') || coalesce(', level ' || nullif(btrim(coalesce(p_item->>'level', '')), ''), ''),
    p_actor_user_id, jsonb_build_object('severity', v_severity, 'via', p_via, 'measured', v_measured));
  return v_id;
end;
$$;

-- Record a rack inspection with any damage found. p_damage: [{ bay, level, component, measurement_kind, measurement_mm, span_mm, severity, description, photo_paths }]
create or replace function public.forge_warehouse_rack_inspect(p_organization_id uuid, p_actor_user_id uuid, p_rack_id uuid, p_data jsonb, p_damage jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rack public.forge_warehouse_racks;
  v_kind text := coalesce(nullif(p_data->>'kind', ''), 'internal');
  v_on date := coalesce(nullif(p_data->>'inspected_on', '')::date, public.forge_warehouse_today(p_organization_id));
  v_count integer := jsonb_array_length(coalesce(p_damage, '[]'::jsonb));
  v_no_answers integer;
  v_id uuid;
  v_item jsonb;
  v_status text;
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  select * into v_rack from public.forge_warehouse_racks where id = p_rack_id and organization_id = p_organization_id for update;
  if not found or v_rack.status = 'removed' then
    raise exception 'Rack not found.' using errcode = 'P0002';
  end if;
  if v_kind not in ('internal','expert') then
    raise exception 'Choose an internal or expert inspection.' using errcode = '22023';
  end if;
  if v_on > public.forge_warehouse_today(p_organization_id) then
    raise exception 'The inspection date can''t be in the future.' using errcode = '22023';
  end if;
  if v_kind = 'expert' and nullif(btrim(coalesce(p_data->>'inspector_name', '')), '') is null then
    raise exception 'Name the rack expert who inspected it.' using errcode = '22023';
  end if;
  select count(*) into v_no_answers from jsonb_each_text(coalesce(p_data->'checklist', '{}'::jsonb)) where value = 'no';
  if v_no_answers > 0 and v_count = 0 then
    raise exception 'A checklist item failed: record the damage or problem it found.' using errcode = '22023';
  end if;

  insert into public.forge_warehouse_rack_inspections (organization_id, rack_id, kind, inspected_on, inspector_user_id, inspector_name, checklist, result, notes, created_by)
  values (p_organization_id, p_rack_id, v_kind, v_on, p_actor_user_id, nullif(btrim(coalesce(p_data->>'inspector_name', '')), ''),
    coalesce(p_data->'checklist', '{}'::jsonb), case when v_count > 0 then 'damage_found' else 'no_damage' end,
    nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id)
  returning id into v_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_damage, '[]'::jsonb)) loop
    perform public.forge_warehouse_add_damage(p_organization_id, p_actor_user_id, p_rack_id, v_id, 'inspection', v_on, v_item);
  end loop;

  update public.forge_warehouse_racks set
    last_internal_on = case when v_kind = 'internal' then greatest(coalesce(last_internal_on, v_on), v_on) else last_internal_on end,
    -- An expert inspection also counts as an internal one.
    last_expert_on = case when v_kind = 'expert' then greatest(coalesce(last_expert_on, v_on), v_on) else last_expert_on end,
    updated_at = now()
  where id = p_rack_id;
  if v_kind = 'expert' then
    update public.forge_warehouse_racks set last_internal_on = greatest(coalesce(last_internal_on, v_on), v_on) where id = p_rack_id;
  end if;
  v_status := public.forge_warehouse_rack_refresh(p_rack_id);
  perform public.forge_warehouse_log(p_organization_id, 'rack', p_rack_id, p_rack_id, 'inspected',
    initcap(v_kind) || ' inspection: ' || case when v_count = 0 then 'no damage' else v_count || ' damage ' || case when v_count = 1 then 'item' else 'items' end end
      || case when v_status = 'out_of_service' then '. Rack out of service.' when v_status = 'restricted' then '. Rack restricted until repaired.' else '' end,
    p_actor_user_id, jsonb_build_object('inspection_id', v_id));
  return v_id;
end;
$$;

-- Report damage outside an inspection (from the rack page or its QR code; p_actor may be null for an anonymous scan).
create or replace function public.forge_warehouse_report_damage(p_organization_id uuid, p_actor_user_id uuid, p_rack_id uuid, p_via text, p_item jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  if not exists (select 1 from public.forge_warehouse_racks where id = p_rack_id and organization_id = p_organization_id and status <> 'removed') then
    raise exception 'Rack not found.' using errcode = 'P0002';
  end if;
  if coalesce(p_via, '') not in ('report','qr') then
    raise exception 'Unknown report source.' using errcode = '22023';
  end if;
  if p_actor_user_id is null and nullif(btrim(coalesce(p_item->>'reporter_name', '')), '') is null then
    raise exception 'Give your name so the damage can be followed up.' using errcode = '22023';
  end if;
  v_id := public.forge_warehouse_add_damage(p_organization_id, p_actor_user_id, p_rack_id, null, p_via, public.forge_warehouse_today(p_organization_id), p_item);
  perform public.forge_warehouse_rack_refresh(p_rack_id);
  return v_id;
end;
$$;

create or replace function public.forge_warehouse_damage_offload(p_organization_id uuid, p_actor_user_id uuid, p_damage_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_damage public.forge_warehouse_rack_damage;
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  select * into v_damage from public.forge_warehouse_rack_damage where id = p_damage_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Damage record not found.' using errcode = 'P0002';
  end if;
  if v_damage.status <> 'open' or v_damage.severity = 'green' then
    raise exception 'Only open amber or red damage is offloaded.' using errcode = '22023';
  end if;
  if v_damage.offloaded_at is not null then
    return;
  end if;
  update public.forge_warehouse_rack_damage set offloaded_at = now(), offloaded_by = p_actor_user_id,
    offload_note = nullif(btrim(coalesce(p_note, '')), ''), updated_at = now()
  where id = v_damage.id;
  perform public.forge_warehouse_log(p_organization_id, 'damage', v_damage.id, v_damage.rack_id, 'offloaded',
    'Bay offloaded and isolated' || coalesce(': ' || nullif(btrim(coalesce(p_note, '')), ''), ''), p_actor_user_id);
end;
$$;

-- Repair: the damaged part replaced (or the rack confirmed safe by its manufacturer or a rack expert).
create or replace function public.forge_warehouse_damage_repair(p_organization_id uuid, p_actor_user_id uuid, p_damage_id uuid, p_note text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_damage public.forge_warehouse_rack_damage;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  select * into v_damage from public.forge_warehouse_rack_damage where id = p_damage_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Damage record not found.' using errcode = 'P0002';
  end if;
  if v_damage.status <> 'open' then
    raise exception 'This damage is already closed.' using errcode = '22023';
  end if;
  if v_damage.severity = 'red' and v_damage.offloaded_at is null then
    raise exception 'Red damage must be offloaded before it is repaired.' using errcode = '22023';
  end if;
  if v_note is null then
    raise exception 'Say what was replaced or who confirmed the rack is safe.' using errcode = '22023';
  end if;
  update public.forge_warehouse_rack_damage set status = 'repaired', repaired_at = now(), repaired_by = p_actor_user_id, repair_note = v_note, updated_at = now()
  where id = v_damage.id;
  perform public.forge_warehouse_log(p_organization_id, 'damage', v_damage.id, v_damage.rack_id, 'repaired', 'Repaired: ' || v_note, p_actor_user_id);
  return public.forge_warehouse_rack_refresh(v_damage.rack_id);
end;
$$;

create or replace function public.forge_warehouse_dock_save(p_organization_id uuid, p_actor_user_id uuid, p_dock_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_dock_id;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_zone uuid := nullif(p_data->>'zone_id', '')::uuid;
  v_leveler text := coalesce(nullif(p_data->>'leveler_type', ''), 'hydraulic');
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  if v_location is null or not public.forge_warehouse_location_ok(p_organization_id, v_location) then
    raise exception 'Choose the location.' using errcode = '22023';
  end if;
  if v_zone is not null and not exists (select 1 from public.forge_warehouse_zones where id = v_zone and organization_id = p_organization_id and location_id = v_location and archived_at is null) then
    raise exception 'That zone isn''t at this location.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_data->>'door_number', '')), '') is null then
    raise exception 'Give the dock door number.' using errcode = '22023';
  end if;
  if v_leveler <> 'none' and nullif(p_data->>'plate_capacity_lb', '') is null then
    raise exception 'Give the leveler or dock plate''s rated capacity (it is on its label).' using errcode = '22023';
  end if;
  if v_id is null then
    insert into public.forge_warehouse_docks (organization_id, location_id, zone_id, door_number, leveler_type, plate_capacity_lb, restraint, has_lights, has_signal_light, status, notes, created_by, updated_by)
    values (p_organization_id, v_location, v_zone, btrim(p_data->>'door_number'), v_leveler, nullif(p_data->>'plate_capacity_lb', '')::numeric,
      coalesce(nullif(p_data->>'restraint', ''), 'wheel_chocks'), coalesce((p_data->>'has_lights')::boolean, true), coalesce((p_data->>'has_signal_light')::boolean, false),
      coalesce(nullif(p_data->>'status', ''), 'in_service'), nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_warehouse_log(p_organization_id, 'dock', v_id, null, 'created', 'Dock door ' || btrim(p_data->>'door_number') || ' added', p_actor_user_id);
  else
    update public.forge_warehouse_docks set location_id = v_location, zone_id = v_zone, door_number = btrim(p_data->>'door_number'), leveler_type = v_leveler,
      plate_capacity_lb = nullif(p_data->>'plate_capacity_lb', '')::numeric, restraint = coalesce(nullif(p_data->>'restraint', ''), 'wheel_chocks'),
      has_lights = coalesce((p_data->>'has_lights')::boolean, true), has_signal_light = coalesce((p_data->>'has_signal_light')::boolean, false),
      status = coalesce(nullif(p_data->>'status', ''), 'in_service'), notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''), updated_by = p_actor_user_id, updated_at = now()
    where id = v_id and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'Dock not found.' using errcode = 'P0002';
    end if;
    perform public.forge_warehouse_log(p_organization_id, 'dock', v_id, null, 'updated', 'Dock updated', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

-- A dock check before loading or unloading a trailer. p_data.answers: { item_key: 'yes' | 'no' | 'na' } for the keys of
-- WAREHOUSE_DOCK_CHECKLIST (restraint, trailer_floor, trailer_jack, plate_secured, lights, area_clear, leveler_ok, signal_light).
create or replace function public.forge_warehouse_dock_check(p_organization_id uuid, p_actor_user_id uuid, p_dock_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dock public.forge_warehouse_docks;
  v_answers jsonb := coalesce(p_data->'answers', '{}'::jsonb);
  v_attached boolean := coalesce((p_data->>'tractor_attached')::boolean, true);
  v_load numeric := nullif(p_data->>'heaviest_load_lb', '')::numeric;
  v_problems text[] := '{}';
  v_number text;
  v_id uuid;
  v_key text;
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  select * into v_dock from public.forge_warehouse_docks where id = p_dock_id and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'Dock not found.' using errcode = 'P0002';
  end if;
  if v_dock.status = 'out_of_service' then
    raise exception 'Dock door % is out of service.', v_dock.door_number using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_data->>'trailer_number', '')), '') is null then
    raise exception 'Give the trailer number.' using errcode = '22023';
  end if;
  if coalesce(p_data->>'operation', '') not in ('loading','unloading','live_load','drop_trailer') then
    raise exception 'Choose loading or unloading.' using errcode = '22023';
  end if;
  foreach v_key in array array['restraint','trailer_floor','area_clear'] || case when v_dock.leveler_type <> 'none' then array['plate_secured','leveler_ok'] else '{}'::text[] end
    || case when v_dock.has_lights then array['lights'] else '{}'::text[] end || case when not v_attached then array['trailer_jack'] else '{}'::text[] end
  loop
    if coalesce(v_answers->>v_key, '') not in ('yes','no','na') then
      raise exception 'Answer every check before the trailer is worked.' using errcode = '22023';
    end if;
  end loop;

  if v_answers->>'restraint' <> 'yes' then
    v_problems := array_append(v_problems, (case v_dock.restraint when 'vehicle_restraint' then 'The vehicle restraint isn''t engaged.' when 'both' then 'The trailer isn''t restrained and chocked.' else 'The trailer wheels aren''t chocked.' end)::text);
  end if;
  if v_answers->>'trailer_floor' = 'no' then
    v_problems := array_append(v_problems, 'The trailer floor is damaged or weak.'::text);
  end if;
  if not v_attached and coalesce(v_answers->>'trailer_jack', '') <> 'yes' then
    v_problems := array_append(v_problems, 'An uncoupled trailer has no jack or stand under its nose.'::text);
  end if;
  if v_dock.leveler_type <> 'none' and v_answers->>'plate_secured' = 'no' then
    v_problems := array_append(v_problems, 'The dock plate or leveler isn''t secured.'::text);
  end if;
  if v_dock.leveler_type <> 'none' and v_answers->>'leveler_ok' = 'no' then
    v_problems := array_append(v_problems, 'The leveler is damaged or not working.'::text);
  end if;
  if v_answers->>'area_clear' = 'no' then
    v_problems := array_append(v_problems, 'The dock area isn''t clear.'::text);
  end if;
  if v_dock.has_lights and v_answers->>'lights' = 'no' then
    v_problems := array_append(v_problems, 'The trailer can''t be lit inside.'::text);
  end if;
  if v_load is not null and v_dock.plate_capacity_lb is not null and v_load > v_dock.plate_capacity_lb then
    v_problems := array_append(v_problems, ('The truck and load (' || trim(to_char(v_load, 'FM9999990')) || ' lb) exceed the dock plate rating (' || trim(to_char(v_dock.plate_capacity_lb, 'FM9999990')) || ' lb).')::text);
  end if;

  perform pg_advisory_xact_lock(hashtext('forge_warehouse_dock_number:' || p_organization_id::text));
  select 'DC-' || to_char(now(), 'YYYY') || '-' || lpad((coalesce(max(substring(check_number from 9)::integer), 0) + 1)::text, 5, '0') into v_number
  from public.forge_warehouse_dock_checks where organization_id = p_organization_id and check_number like 'DC-' || to_char(now(), 'YYYY') || '-%';
  insert into public.forge_warehouse_dock_checks (organization_id, dock_id, check_number, checked_by_user_id, operation, carrier, trailer_number, tractor_attached,
    heaviest_load_lb, answers, result, problems, notes)
  values (p_organization_id, p_dock_id, v_number, p_actor_user_id, p_data->>'operation', nullif(btrim(coalesce(p_data->>'carrier', '')), ''), btrim(p_data->>'trailer_number'),
    v_attached, v_load, v_answers, case when cardinality(v_problems) = 0 then 'safe' else 'unsafe' end, v_problems, nullif(btrim(coalesce(p_data->>'notes', '')), ''))
  returning id into v_id;
  perform public.forge_warehouse_log(p_organization_id, 'dock_check', v_id, null, case when cardinality(v_problems) = 0 then 'safe' else 'unsafe' end,
    'Door ' || v_dock.door_number || ', trailer ' || btrim(p_data->>'trailer_number') || ': '
      || case when cardinality(v_problems) = 0 then 'safe to work' else 'not safe. ' || array_to_string(v_problems, ' ') end,
    p_actor_user_id, jsonb_build_object('dock_id', p_dock_id));
  return v_id;
end;
$$;

create or replace function public.forge_warehouse_dock_release(p_organization_id uuid, p_actor_user_id uuid, p_check_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_check public.forge_warehouse_dock_checks;
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  select * into v_check from public.forge_warehouse_dock_checks where id = p_check_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Dock check not found.' using errcode = 'P0002';
  end if;
  if v_check.released_at is not null then
    return;
  end if;
  update public.forge_warehouse_dock_checks set released_at = now(), released_by = p_actor_user_id where id = v_check.id;
  perform public.forge_warehouse_log(p_organization_id, 'dock_check', v_check.id, null, 'released', 'Trailer ' || v_check.trailer_number || ' released from the dock', p_actor_user_id);
end;
$$;

-- Link a corrective action to rack damage or a failed dock check (once).
create or replace function public.forge_warehouse_link_capa(p_organization_id uuid, p_actor_user_id uuid, p_kind text, p_subject_id uuid, p_capa_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rack uuid;
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  if not exists (select 1 from public.forge_corrective_actions where id = p_capa_id and organization_id = p_organization_id) then
    raise exception 'Corrective action not found.' using errcode = 'P0002';
  end if;
  if p_kind = 'damage' then
    update public.forge_warehouse_rack_damage set capa_id = p_capa_id, updated_at = now()
    where id = p_subject_id and organization_id = p_organization_id and capa_id is null and severity <> 'green'
    returning rack_id into v_rack;
  elsif p_kind = 'dock_check' then
    update public.forge_warehouse_dock_checks set capa_id = p_capa_id
    where id = p_subject_id and organization_id = p_organization_id and capa_id is null and result = 'unsafe';
  else
    raise exception 'Unknown record.' using errcode = '22023';
  end if;
  if not found then
    raise exception 'A corrective action is already linked, or this record doesn''t need one.' using errcode = '22023';
  end if;
  perform public.forge_warehouse_log(p_organization_id, p_kind, p_subject_id, v_rack, 'capa_linked', 'Corrective action opened', p_actor_user_id,
    jsonb_build_object('capa_id', p_capa_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

create or replace function public.forge_warehouse_workflow_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('forge.warehouse_workflow', true), '') <> 'on' and pg_trigger_depth() <= 1 then
    raise exception 'Warehouse records change only through the Warehouse Safety workflow.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

-- Inspections and activity are kept as recorded. Damage keeps what was found; only its follow-up moves on.
-- A dock check keeps its answers; only the release and the corrective action link are added.
create or replace function public.forge_warehouse_record_guard()
returns trigger
language plpgsql
as $$
begin
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Warehouse safety records are kept.' using errcode = '42501';
  end if;
  if tg_table_name in ('forge_warehouse_rack_inspections','forge_warehouse_activity') then
    raise exception 'This record can''t be changed.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_warehouse_rack_damage' then
    if (to_jsonb(new) - array['status','offloaded_at','offloaded_by','offload_note','repaired_at','repaired_by','repair_note','capa_id','updated_at'])
       is distinct from (to_jsonb(old) - array['status','offloaded_at','offloaded_by','offload_note','repaired_at','repaired_by','repair_note','capa_id','updated_at']) then
      raise exception 'Recorded damage can''t be changed; record new damage instead.' using errcode = '42501';
    end if;
    if old.status <> 'open' and new.status is distinct from old.status then
      raise exception 'Closed damage stays closed.' using errcode = '42501';
    end if;
  end if;
  if tg_table_name = 'forge_warehouse_dock_checks' then
    if (to_jsonb(new) - array['released_at','released_by','capa_id']) is distinct from (to_jsonb(old) - array['released_at','released_by','capa_id']) then
      raise exception 'A dock check can''t be changed.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.forge_warehouse_company_guard()
returns trigger
language plpgsql
as $$
declare
  j jsonb := to_jsonb(new);
  v_org uuid := new.organization_id;
  v_ok boolean := true;
begin
  -- Fields are read through jsonb: not every table has every column.
  if tg_table_name in ('forge_warehouse_rack_inspections','forge_warehouse_rack_damage') then
    v_ok := exists (select 1 from public.forge_warehouse_racks where id = (j->>'rack_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and tg_table_name = 'forge_warehouse_rack_damage' and j->>'inspection_id' is not null then
    v_ok := exists (select 1 from public.forge_warehouse_rack_inspections where id = (j->>'inspection_id')::uuid and rack_id = (j->>'rack_id')::uuid);
  end if;
  if v_ok and tg_table_name = 'forge_warehouse_dock_checks' then
    v_ok := exists (select 1 from public.forge_warehouse_docks where id = (j->>'dock_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and tg_table_name in ('forge_warehouse_zones','forge_warehouse_racks','forge_warehouse_docks') then
    v_ok := exists (select 1 from public.locations where id = (j->>'location_id')::uuid and organization_id = v_org);
    if v_ok and j->>'zone_id' is not null then
      v_ok := exists (select 1 from public.forge_warehouse_zones where id = (j->>'zone_id')::uuid and organization_id = v_org);
    end if;
  end if;
  if v_ok and j->>'capa_id' is not null then
    v_ok := exists (select 1 from public.forge_corrective_actions where id = (j->>'capa_id')::uuid and organization_id = v_org);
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
  foreach v_t in array array['forge_warehouse_zones','forge_warehouse_racks','forge_warehouse_rack_inspections','forge_warehouse_rack_damage',
    'forge_warehouse_docks','forge_warehouse_dock_checks','forge_warehouse_activity','forge_warehouse_settings']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_workflow', v_t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_warehouse_workflow_guard()', v_t || '_workflow', v_t);
  end loop;
  foreach v_t in array array['forge_warehouse_rack_inspections','forge_warehouse_rack_damage','forge_warehouse_dock_checks','forge_warehouse_activity']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_record', v_t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.forge_warehouse_record_guard()', v_t || '_record', v_t);
  end loop;
  foreach v_t in array array['forge_warehouse_zones','forge_warehouse_racks','forge_warehouse_rack_inspections','forge_warehouse_rack_damage',
    'forge_warehouse_docks','forge_warehouse_dock_checks']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_company', v_t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_warehouse_company_guard()', v_t || '_company', v_t);
  end loop;
end;
$$;

-- Settings change only through this function.
create or replace function public.forge_warehouse_save_settings(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_warehouse_settings := public.forge_warehouse_settings_for(p_organization_id);
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  insert into public.forge_warehouse_settings (organization_id, internal_rack_days, expert_rack_days, amber_repair_days, sprinkler_clearance_in, esfr_clearance_in, reminder_days, updated_by, updated_at)
  values (p_organization_id,
    coalesce(nullif(p_data->>'internal_rack_days', '')::integer, v.internal_rack_days), coalesce(nullif(p_data->>'expert_rack_days', '')::integer, v.expert_rack_days),
    coalesce(nullif(p_data->>'amber_repair_days', '')::integer, v.amber_repair_days), coalesce(nullif(p_data->>'sprinkler_clearance_in', '')::integer, v.sprinkler_clearance_in),
    coalesce(nullif(p_data->>'esfr_clearance_in', '')::integer, v.esfr_clearance_in), coalesce(nullif(p_data->>'reminder_days', '')::integer, v.reminder_days),
    p_actor_user_id, now())
  on conflict (organization_id) do update set internal_rack_days = excluded.internal_rack_days, expert_rack_days = excluded.expert_rack_days,
    amber_repair_days = excluded.amber_repair_days, sprinkler_clearance_in = excluded.sprinkler_clearance_in, esfr_clearance_in = excluded.esfr_clearance_in,
    reminder_days = excluded.reminder_days, updated_by = excluded.updated_by, updated_at = now();
end;
$$;

-- Damage photos.
insert into storage.buckets (id, name, public, file_size_limit)
values ('forge-warehouse', 'forge-warehouse', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

do $$
declare
  v_t text;
  v_fn text;
begin
  foreach v_t in array array['forge_warehouse_settings','forge_warehouse_zones','forge_warehouse_racks','forge_warehouse_rack_inspections',
    'forge_warehouse_rack_damage','forge_warehouse_docks','forge_warehouse_dock_checks','forge_warehouse_activity','forge_warehouse_notice_log']
  loop
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on public.%I from anon, authenticated', v_t);
    execute format('grant all on public.%I to service_role', v_t);
  end loop;
  foreach v_fn in array array[
    'forge_warehouse_settings_for(uuid)',
    'forge_warehouse_today(uuid)',
    'forge_warehouse_log(uuid, text, uuid, uuid, text, text, uuid, jsonb)',
    'forge_warehouse_rack_refresh(uuid)',
    'forge_warehouse_zone_problems(uuid, uuid)',
    'forge_warehouse_rack_standing(uuid, uuid)',
    'forge_warehouse_ensure_templates(uuid, uuid)',
    'forge_warehouse_location_ok(uuid, uuid)',
    'forge_warehouse_zone_save(uuid, uuid, uuid, jsonb)',
    'forge_warehouse_zone_archive(uuid, uuid, uuid)',
    'forge_warehouse_rack_save(uuid, uuid, uuid, jsonb)',
    'forge_warehouse_rack_remove(uuid, uuid, uuid, text)',
    'forge_warehouse_add_damage(uuid, uuid, uuid, uuid, text, date, jsonb)',
    'forge_warehouse_rack_inspect(uuid, uuid, uuid, jsonb, jsonb)',
    'forge_warehouse_report_damage(uuid, uuid, uuid, text, jsonb)',
    'forge_warehouse_damage_offload(uuid, uuid, uuid, text)',
    'forge_warehouse_damage_repair(uuid, uuid, uuid, text)',
    'forge_warehouse_dock_save(uuid, uuid, uuid, jsonb)',
    'forge_warehouse_dock_check(uuid, uuid, uuid, jsonb)',
    'forge_warehouse_dock_release(uuid, uuid, uuid)',
    'forge_warehouse_link_capa(uuid, uuid, text, uuid, uuid)',
    'forge_warehouse_save_settings(uuid, uuid, jsonb)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_warehouse_workflow_guard() from public, anon, authenticated;
revoke all on function public.forge_warehouse_record_guard() from public, anon, authenticated;
revoke all on function public.forge_warehouse_company_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('warehouse.view', 'warehouse_safety', 'View Warehouse Safety', 'See racks, rack damage, docks and dock checks, zones and trends.', 'Warehouse Safety', 'view', true, true, 'location', false, false, true, 'normal', 10),
  ('warehouse.report', 'warehouse_safety', 'Report Rack Damage', 'Report damage to a storage rack.', 'Warehouse Safety', 'report', true, true, 'location', false, false, true, 'normal', 20),
  ('warehouse.inspect', 'warehouse_safety', 'Inspect Racks and Docks', 'Record rack inspections and dock checks, offload damaged bays and release trailers.', 'Warehouse Safety', 'inspect', true, true, 'location', false, false, true, 'normal', 30),
  ('warehouse.manage', 'warehouse_safety', 'Manage Warehouse Safety', 'Set up racks, docks and zones, sign off repairs and change the settings.', 'Warehouse Safety', 'manage', true, true, 'location', true, false, true, 'sensitive', 40)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('read-only', 'warehouse.view', 'organization'),
  ('standard-user', 'warehouse.view', 'location'),
  ('standard-user', 'warehouse.report', 'location'),
  ('supervisor', 'warehouse.view', 'location'),
  ('supervisor', 'warehouse.report', 'location'),
  ('supervisor', 'warehouse.inspect', 'location'),
  ('safety-manager', 'warehouse.view', 'organization'),
  ('safety-manager', 'warehouse.report', 'organization'),
  ('safety-manager', 'warehouse.inspect', 'organization'),
  ('safety-manager', 'warehouse.manage', 'organization'),
  ('company-admin', 'warehouse.view', 'organization'),
  ('company-admin', 'warehouse.report', 'organization'),
  ('company-admin', 'warehouse.inspect', 'organization'),
  ('company-admin', 'warehouse.manage', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'warehouse.view', 'organization'),
  ('employee', 'warehouse.view', 'location'),
  ('employee', 'warehouse.report', 'location'),
  ('supervisor', 'warehouse.view', 'location'),
  ('supervisor', 'warehouse.report', 'location'),
  ('supervisor', 'warehouse.inspect', 'location'),
  ('location-administrator', 'warehouse.view', 'location'),
  ('location-administrator', 'warehouse.report', 'location'),
  ('location-administrator', 'warehouse.inspect', 'location'),
  ('location-administrator', 'warehouse.manage', 'location'),
  ('company-administrator', 'warehouse.view', 'organization'),
  ('company-administrator', 'warehouse.report', 'organization'),
  ('company-administrator', 'warehouse.inspect', 'organization'),
  ('company-administrator', 'warehouse.manage', 'organization'),
  ('company-owner', 'warehouse.view', 'organization'),
  ('company-owner', 'warehouse.report', 'organization'),
  ('company-owner', 'warehouse.inspect', 'organization'),
  ('company-owner', 'warehouse.manage', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
