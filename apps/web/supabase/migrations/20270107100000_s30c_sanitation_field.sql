-- Port slice 30c: Sanitation field reports (spills, concern reports, pest devices and pest checks, environmental samples).
--
-- 1.0 (industrial_sanitation_spills, _concern_reports, _pest_devices, _pest_findings, _environmental_samples):
--   * Spills (SPILL-) with product, quantity, cause, equipment and hazards (slip/fall, dust, contamination, pests), moved
--     to any of reported, cleanup in progress, cleaned, verified or closed by anyone allowed to clean.
--   * Concern reports in 13 types, recorded and listed; nothing moved them on.
--   * Pest devices (PD-) with type, target pest, placement, vendor and service frequency; pest findings with category,
--     species, count, activity, droppings, nesting, entry point and product exposure. A finding never became a
--     sanitation finding or corrective action, and the device's next service date was never moved.
--   * Environmental samples (EM-): ATP, swab, air, water; a failed result opened a major finding and corrective action.
--
-- What 2.0 changes:
--   * Spills move forward only: reported -> cleanup in progress -> cleaned -> verified -> closed (cleaned can come
--     straight from reported). Verifying and closing need sanitation.verify. A spill can record a finding.
--   * Concerns move on: in review, resolved or dismissed (with a note), or turned into a finding. Managers are told of
--     new concerns. Anyone with a sanitation right beyond viewing can report.
--   * A pest check on a device moves its next check on by the device's frequency. Activity becomes a finding: product
--     exposure is critical, high activity or nesting major, moderate activity minor (critical and major get a
--     corrective action in the app).
--   * A sample's result is recorded once (passed or failed). A failure opens a finding: critical in a food-contact
--     zone, major otherwise, unless the person picks the severity.
--   * Findings record where they came from (source_type, source_id).
--
-- Changes only inside the functions below (they set forge.sanitation_workflow).

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

alter table public.forge_sanitation_activity drop constraint if exists forge_sanitation_activity_subject_type_check;
alter table public.forge_sanitation_activity add constraint forge_sanitation_activity_subject_type_check
  check (subject_type in ('zone', 'area', 'template', 'profile', 'inspection', 'finding', 'dust', 'chemical', 'schedule', 'task', 'verification', 'air',
    'spill', 'concern', 'pest_device', 'pest_check', 'sample'));

alter table public.forge_sanitation_findings add column if not exists source_type text
  check (source_type is null or source_type in ('spill', 'concern', 'pest_check', 'sample', 'task'));
alter table public.forge_sanitation_findings add column if not exists source_id uuid;

create table if not exists public.forge_sanitation_spills (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  spill_number text not null,
  location_id uuid not null references public.locations(id) on delete cascade,
  area_id uuid references public.forge_sanitation_areas(id) on delete restrict,
  asset_id uuid references public.forge_assets(id) on delete set null,
  exact_location text check (exact_location is null or char_length(exact_location) <= 500),
  product text not null check (char_length(product) between 1 and 300),
  estimated_quantity text check (estimated_quantity is null or char_length(estimated_quantity) <= 120),
  cause text check (cause is null or char_length(cause) <= 4000),
  slip_fall_hazard boolean not null default false,
  dust_hazard boolean not null default false,
  contamination_concern boolean not null default false,
  pest_concern boolean not null default false,
  production_impact text check (production_impact is null or char_length(production_impact) <= 4000),
  photos text[] not null default '{}' check (cardinality(photos) <= 10),
  status text not null default 'reported' check (status in ('reported', 'cleanup_in_progress', 'cleaned', 'verified', 'closed')),
  reported_by uuid references auth.users(id) on delete set null,
  reported_at timestamptz not null default now(),
  cleanup_started_at timestamptz,
  cleanup_started_by uuid references auth.users(id) on delete set null,
  cleaned_at timestamptz,
  cleaned_by uuid references auth.users(id) on delete set null,
  cleanup_note text check (cleanup_note is null or char_length(cleanup_note) <= 2000),
  verified_at timestamptz,
  verified_by uuid references auth.users(id) on delete set null,
  closed_at timestamptz,
  closed_by uuid references auth.users(id) on delete set null,
  close_note text check (close_note is null or char_length(close_note) <= 2000),
  finding_id uuid references public.forge_sanitation_findings(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_sanitation_spills_number unique (organization_id, spill_number)
);

create index if not exists forge_sanitation_spills_status_idx on public.forge_sanitation_spills (organization_id, location_id, status, reported_at desc);

create table if not exists public.forge_sanitation_concerns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  concern_number text not null,
  location_id uuid not null references public.locations(id) on delete cascade,
  area_id uuid references public.forge_sanitation_areas(id) on delete restrict,
  concern_type text not null check (concern_type in ('dust', 'grain_spill', 'pest', 'chemical', 'trash', 'equipment', 'water', 'drain',
    'food_contamination', 'foreign_material', 'employee_gmp', 'grounds', 'other')),
  description text not null check (char_length(description) between 1 and 4000),
  photos text[] not null default '{}' check (cardinality(photos) <= 10),
  status text not null default 'open' check (status in ('open', 'in_review', 'resolved', 'dismissed', 'converted')),
  reported_by uuid references auth.users(id) on delete set null,
  reported_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  resolution_note text check (resolution_note is null or char_length(resolution_note) <= 2000),
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  finding_id uuid references public.forge_sanitation_findings(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_sanitation_concerns_number unique (organization_id, concern_number),
  constraint forge_sanitation_concerns_closed check (status not in ('resolved', 'dismissed') or resolution_note is not null)
);

create index if not exists forge_sanitation_concerns_status_idx on public.forge_sanitation_concerns (organization_id, location_id, status, reported_at desc);

create table if not exists public.forge_sanitation_pest_devices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  device_number text not null check (char_length(device_number) between 1 and 40),
  location_id uuid not null references public.locations(id) on delete cascade,
  zone_id uuid references public.forge_sanitation_zones(id) on delete restrict,
  area_id uuid references public.forge_sanitation_areas(id) on delete restrict,
  device_type text not null default 'trap' check (device_type in ('trap', 'bait_station', 'light_trap', 'glue_board', 'monitor', 'other')),
  target_pest text not null default 'rodent' check (target_pest in ('rodent', 'insect', 'bird', 'other')),
  placement text check (placement is null or char_length(placement) <= 300),
  vendor text check (vendor is null or char_length(vendor) <= 200),
  service_frequency text not null default 'weekly' check (service_frequency in ('daily', 'weekly', 'biweekly', 'monthly', 'quarterly')),
  last_checked_at timestamptz,
  next_check_at timestamptz,
  status text not null default 'active' check (status in ('active', 'inactive')),
  notes text check (notes is null or char_length(notes) <= 2000),
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_sanitation_pest_devices_number_idx
  on public.forge_sanitation_pest_devices (organization_id, lower(device_number)) where archived_at is null;
create index if not exists forge_sanitation_pest_devices_due_idx on public.forge_sanitation_pest_devices (organization_id, location_id, next_check_at) where archived_at is null;

create table if not exists public.forge_sanitation_pest_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  device_id uuid references public.forge_sanitation_pest_devices(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete cascade,
  area_id uuid references public.forge_sanitation_areas(id) on delete restrict,
  activity_level text not null check (activity_level in ('none', 'low', 'moderate', 'high')),
  pest_category text check (pest_category is null or pest_category in ('rodent', 'insect', 'bird', 'other')),
  species text check (species is null or char_length(species) <= 120),
  number_observed integer check (number_observed is null or number_observed between 0 and 100000),
  evidence text check (evidence is null or char_length(evidence) <= 4000),
  droppings boolean not null default false,
  nesting boolean not null default false,
  entry_point text check (entry_point is null or char_length(entry_point) <= 300),
  product_exposure boolean not null default false,
  service_performed text check (service_performed is null or char_length(service_performed) <= 2000),
  photos text[] not null default '{}' check (cardinality(photos) <= 10),
  observed_at timestamptz not null default now(),
  recorded_by uuid references auth.users(id) on delete set null,
  finding_id uuid references public.forge_sanitation_findings(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint forge_sanitation_pest_checks_category check (activity_level = 'none' or pest_category is not null)
);

create index if not exists forge_sanitation_pest_checks_device_idx on public.forge_sanitation_pest_checks (device_id, observed_at desc);
create index if not exists forge_sanitation_pest_checks_org_idx on public.forge_sanitation_pest_checks (organization_id, location_id, observed_at desc);

create table if not exists public.forge_sanitation_samples (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  sample_number text not null,
  location_id uuid not null references public.locations(id) on delete cascade,
  zone_id uuid references public.forge_sanitation_zones(id) on delete restrict,
  area_id uuid references public.forge_sanitation_areas(id) on delete restrict,
  sample_point text not null check (char_length(sample_point) between 1 and 300),
  sample_type text not null default 'swab' check (sample_type in ('atp', 'swab', 'air', 'water', 'product', 'other')),
  test_name text check (test_name is null or char_length(test_name) <= 200),
  laboratory text check (laboratory is null or char_length(laboratory) <= 200),
  lot_batch text check (lot_batch is null or char_length(lot_batch) <= 120),
  collected_at timestamptz not null default now(),
  collected_by uuid references auth.users(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'passed', 'failed', 'cancelled')),
  result text check (result is null or char_length(result) <= 200),
  result_units text check (result_units is null or char_length(result_units) <= 64),
  detection_limit text check (detection_limit is null or char_length(detection_limit) <= 64),
  result_at timestamptz,
  result_by uuid references auth.users(id) on delete set null,
  notes text check (notes is null or char_length(notes) <= 2000),
  photos text[] not null default '{}' check (cardinality(photos) <= 10),
  finding_id uuid references public.forge_sanitation_findings(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_sanitation_samples_number unique (organization_id, sample_number),
  constraint forge_sanitation_samples_result check (status not in ('passed', 'failed') or (result is not null and result_at is not null))
);

create index if not exists forge_sanitation_samples_status_idx on public.forge_sanitation_samples (organization_id, location_id, status, collected_at desc);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- An area at a company location (archived areas refused), or the location itself. Returns the area (null fields
-- without one) after checking the location.
create or replace function public.forge_sanitation_place(p_organization_id uuid, p_location_id uuid, p_area_id uuid)
returns public.forge_sanitation_areas
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.forge_sanitation_areas;
begin
  if p_area_id is not null then
    select * into v from public.forge_sanitation_areas where id = p_area_id and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'That area wasn''t found.' using errcode = 'P0002';
    end if;
  else
    v.location_id := p_location_id;
  end if;
  perform public.forge_sanitation_location_ok(p_organization_id, v.location_id);
  return v;
end;
$$;

-- Records a finding from a field report and notes where it came from. Returns { id, finding_number, severity }.
create or replace function public.forge_sanitation_finding_from(p_organization_id uuid, p_actor uuid, p_source_type text, p_source_id uuid,
  p_location_id uuid, p_area_id uuid, p_category text, p_title text, p_description text, p_severity text, p_photos text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  v := public.forge_sanitation_finding_create(p_organization_id, p_actor, jsonb_build_object(
    'location_id', p_location_id, 'area_id', p_area_id, 'category', p_category, 'title', left(p_title, 300),
    'description', left(p_description, 4000), 'severity', p_severity));
  update public.forge_sanitation_findings set source_type = p_source_type, source_id = p_source_id,
    photos = coalesce(p_photos[1:20], '{}'), updated_at = now()
  where id = (v->>'id')::uuid;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Spills
-- ---------------------------------------------------------------------------

-- p_data: { location_id, area_id, asset_id, exact_location, product, estimated_quantity, cause, slip_fall_hazard, dust_hazard,
--           contamination_concern, pest_concern, production_impact, photos[] }
create or replace function public.forge_sanitation_spill_report(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_place public.forge_sanitation_areas;
  v_asset uuid := nullif(p_data->>'asset_id', '')::uuid;
  v_id uuid;
  v_number text;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  v_place := public.forge_sanitation_place(p_organization_id, nullif(p_data->>'location_id', '')::uuid, nullif(p_data->>'area_id', '')::uuid);
  if nullif(btrim(coalesce(p_data->>'product', '')), '') is null then
    raise exception 'Say what was spilled.' using errcode = '22023';
  end if;
  if v_asset is not null and not exists (select 1 from public.forge_assets where id = v_asset and organization_id = p_organization_id) then
    raise exception 'Choose the company''s own equipment.' using errcode = '22023';
  end if;
  v_number := public.forge_sanitation_next_number(p_organization_id, 'SPL');
  insert into public.forge_sanitation_spills (organization_id, spill_number, location_id, area_id, asset_id, exact_location, product, estimated_quantity,
    cause, slip_fall_hazard, dust_hazard, contamination_concern, pest_concern, production_impact, photos, reported_by)
  values (p_organization_id, v_number, v_place.location_id, v_place.id, v_asset, nullif(btrim(coalesce(p_data->>'exact_location', '')), ''),
    left(btrim(p_data->>'product'), 300), nullif(btrim(coalesce(p_data->>'estimated_quantity', '')), ''), nullif(btrim(coalesce(p_data->>'cause', '')), ''),
    coalesce((p_data->>'slip_fall_hazard')::boolean, false), coalesce((p_data->>'dust_hazard')::boolean, false),
    coalesce((p_data->>'contamination_concern')::boolean, false), coalesce((p_data->>'pest_concern')::boolean, false),
    nullif(btrim(coalesce(p_data->>'production_impact', '')), ''),
    public.forge_sanitation_photo_paths(p_data->'photos', p_organization_id || '/reports/' || p_actor_user_id || '/'), p_actor_user_id)
  returning id into v_id;
  perform public.forge_sanitation_log(p_organization_id, 'spill', v_id, 'reported', v_number || ' reported: ' || left(btrim(p_data->>'product'), 200), p_actor_user_id);
  return jsonb_build_object('id', v_id, 'spill_number', v_number, 'location_id', v_place.location_id);
end;
$$;

-- p_action: start | cleaned | verify | close. p_note: what was done (cleaned) or a closing note.
create or replace function public.forge_sanitation_spill_move(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_action text, p_note text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.forge_sanitation_spills;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_to text;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into s from public.forge_sanitation_spills where id = p_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That spill wasn''t found.' using errcode = 'P0002';
  end if;
  v_to := case p_action when 'start' then 'cleanup_in_progress' when 'cleaned' then 'cleaned' when 'verify' then 'verified' when 'close' then 'closed' end;
  if v_to is null then
    raise exception 'Unknown action.' using errcode = '22023';
  end if;
  if not ((p_action = 'start' and s.status = 'reported')
       or (p_action = 'cleaned' and s.status in ('reported', 'cleanup_in_progress'))
       or (p_action = 'verify' and s.status = 'cleaned')
       or (p_action = 'close' and s.status = 'verified')) then
    raise exception 'A % spill can''t be %.', replace(s.status, '_', ' '),
      case p_action when 'start' then 'started' when 'cleaned' then 'marked cleaned' when 'verify' then 'verified' else 'closed' end using errcode = '22023';
  end if;
  update public.forge_sanitation_spills set
    status = v_to,
    cleanup_started_at = case when p_action = 'start' then now() else cleanup_started_at end,
    cleanup_started_by = case when p_action = 'start' then p_actor_user_id else cleanup_started_by end,
    cleaned_at = case when p_action = 'cleaned' then now() else cleaned_at end,
    cleaned_by = case when p_action = 'cleaned' then p_actor_user_id else cleaned_by end,
    cleanup_note = case when p_action = 'cleaned' then v_note else cleanup_note end,
    verified_at = case when p_action = 'verify' then now() else verified_at end,
    verified_by = case when p_action = 'verify' then p_actor_user_id else verified_by end,
    closed_at = case when p_action = 'close' then now() else closed_at end,
    closed_by = case when p_action = 'close' then p_actor_user_id else closed_by end,
    close_note = case when p_action = 'close' then v_note else close_note end,
    updated_at = now()
  where id = p_id;
  perform public.forge_sanitation_log(p_organization_id, 'spill', p_id, p_action,
    case p_action when 'start' then 'Clean-up started' when 'cleaned' then 'Cleaned' when 'verify' then 'Clean-up verified' else 'Closed' end
      || coalesce(': ' || v_note, ''), p_actor_user_id);
  return v_to;
end;
$$;

create or replace function public.forge_sanitation_spill_finding(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_severity text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.forge_sanitation_spills;
  v jsonb;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into s from public.forge_sanitation_spills where id = p_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That spill wasn''t found.' using errcode = 'P0002';
  end if;
  if s.finding_id is not null then
    raise exception 'This spill already has a finding.' using errcode = '23505';
  end if;
  v := public.forge_sanitation_finding_from(p_organization_id, p_actor_user_id, 'spill', s.id, s.location_id, s.area_id, 'spill',
    'Spill ' || s.spill_number || ': ' || s.product,
    concat_ws(' ', s.estimated_quantity, s.cause, case when s.contamination_concern then 'Possible product contamination.' end,
      case when s.dust_hazard then 'Combustible dust hazard.' end, case when s.slip_fall_hazard then 'Slip and fall hazard.' end),
    coalesce(nullif(p_severity, ''), 'major'), s.photos);
  update public.forge_sanitation_spills set finding_id = (v->>'id')::uuid, updated_at = now() where id = p_id;
  perform public.forge_sanitation_log(p_organization_id, 'spill', p_id, 'finding', 'Finding ' || (v->>'finding_number') || ' recorded', p_actor_user_id);
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Concern reports
-- ---------------------------------------------------------------------------

-- p_data: { location_id, area_id, concern_type, description, photos[] }
create or replace function public.forge_sanitation_concern_report(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_place public.forge_sanitation_areas;
  v_type text := coalesce(nullif(p_data->>'concern_type', ''), 'other');
  v_id uuid;
  v_number text;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  v_place := public.forge_sanitation_place(p_organization_id, nullif(p_data->>'location_id', '')::uuid, nullif(p_data->>'area_id', '')::uuid);
  if v_type not in ('dust', 'grain_spill', 'pest', 'chemical', 'trash', 'equipment', 'water', 'drain', 'food_contamination', 'foreign_material', 'employee_gmp', 'grounds', 'other') then
    raise exception 'Choose what kind of concern it is.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_data->>'description', '')), '') is null then
    raise exception 'Describe the concern.' using errcode = '22023';
  end if;
  v_number := public.forge_sanitation_next_number(p_organization_id, 'CON');
  insert into public.forge_sanitation_concerns (organization_id, concern_number, location_id, area_id, concern_type, description, photos, reported_by)
  values (p_organization_id, v_number, v_place.location_id, v_place.id, v_type, left(btrim(p_data->>'description'), 4000),
    public.forge_sanitation_photo_paths(p_data->'photos', p_organization_id || '/reports/' || p_actor_user_id || '/'), p_actor_user_id)
  returning id into v_id;
  perform public.forge_sanitation_log(p_organization_id, 'concern', v_id, 'reported', v_number || ' reported', p_actor_user_id);
  return jsonb_build_object('id', v_id, 'concern_number', v_number, 'location_id', v_place.location_id);
end;
$$;

-- p_action: review | resolve | dismiss | convert. Resolve and dismiss need a note; convert takes p_severity and
-- returns the finding.
create or replace function public.forge_sanitation_concern_move(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_action text, p_note text, p_severity text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.forge_sanitation_concerns;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v jsonb := '{}'::jsonb;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into c from public.forge_sanitation_concerns where id = p_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That concern wasn''t found.' using errcode = 'P0002';
  end if;
  if c.status not in ('open', 'in_review') or (p_action = 'review' and c.status <> 'open') then
    raise exception 'This concern has already been dealt with.' using errcode = '22023';
  end if;
  if p_action = 'review' then
    update public.forge_sanitation_concerns set status = 'in_review', reviewed_by = p_actor_user_id, reviewed_at = now(), updated_at = now() where id = p_id;
  elsif p_action in ('resolve', 'dismiss') then
    if v_note is null then
      raise exception 'Say how it was %.', case when p_action = 'resolve' then 'resolved' else 'dismissed, and why' end using errcode = '22023';
    end if;
    update public.forge_sanitation_concerns set status = case when p_action = 'resolve' then 'resolved' else 'dismissed' end, resolution_note = left(v_note, 2000),
      resolved_by = p_actor_user_id, resolved_at = now(), updated_at = now() where id = p_id;
  elsif p_action = 'convert' then
    v := public.forge_sanitation_finding_from(p_organization_id, p_actor_user_id, 'concern', c.id, c.location_id, c.area_id, c.concern_type,
      coalesce(v_note, 'Concern ' || c.concern_number || ': ' || replace(c.concern_type, '_', ' ')), c.description, coalesce(nullif(p_severity, ''), 'minor'), c.photos);
    update public.forge_sanitation_concerns set status = 'converted', finding_id = (v->>'id')::uuid, resolved_by = p_actor_user_id, resolved_at = now(), updated_at = now()
    where id = p_id;
  else
    raise exception 'Unknown action.' using errcode = '22023';
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'concern', p_id, p_action,
    case p_action when 'review' then 'Under review' when 'resolve' then 'Resolved: ' || v_note when 'dismiss' then 'Dismissed: ' || v_note
      else 'Recorded as finding ' || (v->>'finding_number') end, p_actor_user_id);
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Pest devices and checks
-- ---------------------------------------------------------------------------

-- p_data: { location_id, zone_id, area_id, device_number (blank = next PD-0001), device_type, target_pest, placement, vendor,
--           service_frequency, next_check_at, status, notes }
create or replace function public.forge_sanitation_pest_device_save(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  d public.forge_sanitation_pest_devices;
  v_place public.forge_sanitation_areas;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_zone uuid := nullif(p_data->>'zone_id', '')::uuid;
  v_number text := nullif(btrim(coalesce(p_data->>'device_number', '')), '');
  v_type text := coalesce(nullif(p_data->>'device_type', ''), 'trap');
  v_pest text := coalesce(nullif(p_data->>'target_pest', ''), 'rodent');
  v_frequency text := coalesce(nullif(p_data->>'service_frequency', ''), 'weekly');
  v_status text := coalesce(nullif(p_data->>'status', ''), 'active');
  v_n integer;
  v_id uuid;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if p_id is not null then
    select * into d from public.forge_sanitation_pest_devices where id = p_id and organization_id = p_organization_id for update;
    if not found or d.archived_at is not null then
      raise exception 'That pest device wasn''t found.' using errcode = 'P0002';
    end if;
    v_location := d.location_id;
  end if;
  v_place := public.forge_sanitation_place(p_organization_id, v_location, nullif(p_data->>'area_id', '')::uuid);
  if p_id is not null and v_place.location_id <> d.location_id then
    raise exception 'Choose an area at the device''s location.' using errcode = '22023';
  end if;
  v_zone := coalesce(v_zone, v_place.zone_id);
  if v_zone is not null and not exists (select 1 from public.forge_sanitation_zones where id = v_zone and organization_id = p_organization_id and location_id = v_place.location_id) then
    raise exception 'Choose a zone at the device''s location.' using errcode = '22023';
  end if;
  if v_type not in ('trap', 'bait_station', 'light_trap', 'glue_board', 'monitor', 'other') or v_pest not in ('rodent', 'insect', 'bird', 'other') then
    raise exception 'Choose the device type and the pest it targets.' using errcode = '22023';
  end if;
  if v_frequency not in ('daily', 'weekly', 'biweekly', 'monthly', 'quarterly') then
    raise exception 'Choose how often the device is checked.' using errcode = '22023';
  end if;
  if v_status not in ('active', 'inactive') then
    raise exception 'A device is active or inactive.' using errcode = '22023';
  end if;
  if v_number is null and p_id is null then
    insert into public.forge_sanitation_counters (organization_id, kind, year, last_value) values (p_organization_id, 'PD', 0, 1)
    on conflict (organization_id, kind, year) do update set last_value = public.forge_sanitation_counters.last_value + 1
    returning last_value into v_n;
    v_number := 'PD-' || lpad(v_n::text, 4, '0');
  end if;
  v_number := coalesce(v_number, d.device_number);
  if exists (select 1 from public.forge_sanitation_pest_devices where organization_id = p_organization_id and lower(device_number) = lower(v_number)
             and archived_at is null and id is distinct from p_id) then
    raise exception 'Device % already exists.', v_number using errcode = '23505';
  end if;
  if p_id is null then
    insert into public.forge_sanitation_pest_devices (organization_id, device_number, location_id, zone_id, area_id, device_type, target_pest, placement, vendor,
      service_frequency, next_check_at, status, notes, created_by)
    values (p_organization_id, left(v_number, 40), v_place.location_id, v_zone, v_place.id, v_type, v_pest, nullif(btrim(coalesce(p_data->>'placement', '')), ''),
      nullif(btrim(coalesce(p_data->>'vendor', '')), ''), v_frequency, coalesce(nullif(p_data->>'next_check_at', '')::timestamptz, now()), v_status,
      nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id)
    returning id into v_id;
    perform public.forge_sanitation_log(p_organization_id, 'pest_device', v_id, 'created', 'Pest device ' || v_number || ' added', p_actor_user_id);
  else
    update public.forge_sanitation_pest_devices set device_number = left(v_number, 40), zone_id = v_zone, area_id = v_place.id, device_type = v_type, target_pest = v_pest,
      placement = nullif(btrim(coalesce(p_data->>'placement', '')), ''), vendor = nullif(btrim(coalesce(p_data->>'vendor', '')), ''),
      service_frequency = v_frequency, next_check_at = coalesce(nullif(p_data->>'next_check_at', '')::timestamptz, next_check_at), status = v_status,
      notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''), updated_at = now()
    where id = p_id;
    v_id := p_id;
    perform public.forge_sanitation_log(p_organization_id, 'pest_device', v_id, 'updated', 'Pest device ' || v_number || ' updated', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

create or replace function public.forge_sanitation_pest_device_archive(p_organization_id uuid, p_actor_user_id uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  update public.forge_sanitation_pest_devices set archived_at = now(), updated_at = now()
  where id = p_id and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'That pest device wasn''t found.' using errcode = 'P0002';
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'pest_device', p_id, 'archived', 'Pest device removed', p_actor_user_id);
end;
$$;

-- The finding severity for pest activity, or null when none is needed.
create or replace function public.forge_sanitation_pest_severity(p_activity text, p_nesting boolean, p_product_exposure boolean)
returns text
language sql
immutable
as $$
  select case
    when coalesce(p_product_exposure, false) then 'critical'
    when p_activity = 'high' or coalesce(p_nesting, false) then 'major'
    when p_activity = 'moderate' then 'minor'
  end;
$$;

-- p_data: { device_id | location_id, area_id, activity_level, pest_category, species, number_observed, evidence, droppings,
--           nesting, entry_point, product_exposure, service_performed, photos[], observed_at }
-- Returns { id, finding_id, finding_number, severity }.
create or replace function public.forge_sanitation_pest_check(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  d public.forge_sanitation_pest_devices;
  v_place public.forge_sanitation_areas;
  v_activity text := coalesce(nullif(p_data->>'activity_level', ''), '');
  v_category text := nullif(p_data->>'pest_category', '');
  v_observed timestamptz := coalesce(nullif(p_data->>'observed_at', '')::timestamptz, now());
  v_count integer := nullif(p_data->>'number_observed', '')::integer;
  v_nesting boolean := coalesce((p_data->>'nesting')::boolean, false);
  v_exposure boolean := coalesce((p_data->>'product_exposure')::boolean, false);
  v_photos text[];
  v_severity text;
  v_finding jsonb;
  v_id uuid;
  v_next timestamptz;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if nullif(p_data->>'device_id', '') is not null then
    select * into d from public.forge_sanitation_pest_devices where id = (p_data->>'device_id')::uuid and organization_id = p_organization_id and archived_at is null for update;
    if not found then
      raise exception 'That pest device wasn''t found.' using errcode = 'P0002';
    end if;
    v_place := public.forge_sanitation_place(p_organization_id, d.location_id, d.area_id);
  else
    v_place := public.forge_sanitation_place(p_organization_id, nullif(p_data->>'location_id', '')::uuid, nullif(p_data->>'area_id', '')::uuid);
  end if;
  if v_activity not in ('none', 'low', 'moderate', 'high') then
    raise exception 'Choose the activity seen: none, low, moderate or high.' using errcode = '22023';
  end if;
  if v_activity = 'none' then
    v_category := null;
    if v_nesting or v_exposure or coalesce(v_count, 0) > 0 then
      raise exception 'Activity is "none" but pests or signs of them were recorded.' using errcode = '22023';
    end if;
  elsif v_category is null or v_category not in ('rodent', 'insect', 'bird', 'other') then
    raise exception 'Choose the kind of pest.' using errcode = '22023';
  end if;
  if v_count is not null and v_count < 0 then
    raise exception 'The number seen is 0 or more.' using errcode = '22023';
  end if;
  if d.id is null and v_activity = 'none' then
    raise exception 'Record pest activity, or check a device.' using errcode = '22023';
  end if;
  if v_observed > now() + interval '5 minutes' then
    raise exception 'The time seen can''t be in the future.' using errcode = '22023';
  end if;
  v_photos := public.forge_sanitation_photo_paths(p_data->'photos', p_organization_id || '/reports/' || p_actor_user_id || '/');
  insert into public.forge_sanitation_pest_checks (organization_id, device_id, location_id, area_id, activity_level, pest_category, species, number_observed, evidence,
    droppings, nesting, entry_point, product_exposure, service_performed, photos, observed_at, recorded_by)
  values (p_organization_id, d.id, v_place.location_id, v_place.id, v_activity, v_category, nullif(btrim(coalesce(p_data->>'species', '')), ''), v_count,
    nullif(btrim(coalesce(p_data->>'evidence', '')), ''), coalesce((p_data->>'droppings')::boolean, false), v_nesting,
    nullif(btrim(coalesce(p_data->>'entry_point', '')), ''), v_exposure, nullif(btrim(coalesce(p_data->>'service_performed', '')), ''), v_photos, v_observed, p_actor_user_id)
  returning id into v_id;

  if d.id is not null then
    v_next := v_observed;
    loop
      v_next := public.forge_sanitation_advance(v_next, d.service_frequency);
      exit when v_next > now();
    end loop;
    update public.forge_sanitation_pest_devices set last_checked_at = greatest(coalesce(last_checked_at, v_observed), v_observed),
      next_check_at = greatest(next_check_at, v_next), updated_at = now()
    where id = d.id;
    perform public.forge_sanitation_log(p_organization_id, 'pest_device', d.id, 'checked', 'Checked: ' || v_activity || ' activity', p_actor_user_id);
  end if;

  v_severity := public.forge_sanitation_pest_severity(v_activity, v_nesting, v_exposure);
  if v_severity is not null then
    v_finding := public.forge_sanitation_finding_from(p_organization_id, p_actor_user_id, 'pest_check', v_id, v_place.location_id, v_place.id, 'pest',
      initcap(v_activity) || ' ' || v_category || ' activity' || coalesce(' at device ' || d.device_number, '') || case when v_exposure then ' with product exposure' else '' end,
      concat_ws(' ', nullif(btrim(coalesce(p_data->>'species', '')), ''), case when v_count is not null then v_count || ' seen.' end,
        nullif(btrim(coalesce(p_data->>'evidence', '')), ''), case when v_nesting then 'Nesting.' end,
        case when coalesce((p_data->>'droppings')::boolean, false) then 'Droppings.' end, 'Entry point: ' || nullif(btrim(coalesce(p_data->>'entry_point', '')), '')),
      v_severity, v_photos);
    update public.forge_sanitation_pest_checks set finding_id = (v_finding->>'id')::uuid where id = v_id;
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'pest_check', v_id, 'recorded',
    'Pest check: ' || v_activity || ' activity' || coalesce('; finding ' || (v_finding->>'finding_number'), ''), p_actor_user_id);
  return jsonb_build_object('id', v_id, 'finding_id', v_finding->>'id', 'finding_number', v_finding->>'finding_number', 'severity', v_severity);
end;
$$;

-- ---------------------------------------------------------------------------
-- Environmental samples
-- ---------------------------------------------------------------------------

-- p_data: { location_id, zone_id, area_id, sample_point, sample_type, test_name, laboratory, lot_batch, collected_at, notes }
create or replace function public.forge_sanitation_sample_collect(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_place public.forge_sanitation_areas;
  v_zone uuid := nullif(p_data->>'zone_id', '')::uuid;
  v_type text := coalesce(nullif(p_data->>'sample_type', ''), 'swab');
  v_collected timestamptz := coalesce(nullif(p_data->>'collected_at', '')::timestamptz, now());
  v_id uuid;
  v_number text;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  v_place := public.forge_sanitation_place(p_organization_id, nullif(p_data->>'location_id', '')::uuid, nullif(p_data->>'area_id', '')::uuid);
  v_zone := coalesce(v_zone, v_place.zone_id);
  if v_zone is not null and not exists (select 1 from public.forge_sanitation_zones where id = v_zone and organization_id = p_organization_id and location_id = v_place.location_id) then
    raise exception 'Choose a zone at the sample''s location.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_data->>'sample_point', '')), '') is null then
    raise exception 'Say where the sample was taken.' using errcode = '22023';
  end if;
  if v_type not in ('atp', 'swab', 'air', 'water', 'product', 'other') then
    raise exception 'Choose the sample type.' using errcode = '22023';
  end if;
  if v_collected > now() + interval '5 minutes' then
    raise exception 'The collection time can''t be in the future.' using errcode = '22023';
  end if;
  v_number := public.forge_sanitation_next_number(p_organization_id, 'EM');
  insert into public.forge_sanitation_samples (organization_id, sample_number, location_id, zone_id, area_id, sample_point, sample_type, test_name, laboratory,
    lot_batch, collected_at, collected_by, notes)
  values (p_organization_id, v_number, v_place.location_id, v_zone, v_place.id, left(btrim(p_data->>'sample_point'), 300), v_type,
    nullif(btrim(coalesce(p_data->>'test_name', '')), ''), nullif(btrim(coalesce(p_data->>'laboratory', '')), ''), nullif(btrim(coalesce(p_data->>'lot_batch', '')), ''),
    v_collected, p_actor_user_id, nullif(btrim(coalesce(p_data->>'notes', '')), ''))
  returning id into v_id;
  perform public.forge_sanitation_log(p_organization_id, 'sample', v_id, 'collected', v_number || ' collected at ' || left(btrim(p_data->>'sample_point'), 200), p_actor_user_id);
  return jsonb_build_object('id', v_id, 'sample_number', v_number);
end;
$$;

-- p_data: { outcome (passed|failed|cancelled), result, result_units, detection_limit, notes, photos[], severity (optional, failed) }
-- Returns { status, finding_id, finding_number, severity }.
create or replace function public.forge_sanitation_sample_result(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.forge_sanitation_samples;
  v_outcome text := p_data->>'outcome';
  v_result text := nullif(btrim(coalesce(p_data->>'result', '')), '');
  v_severity text := nullif(p_data->>'severity', '');
  v_food boolean;
  v_finding jsonb;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into s from public.forge_sanitation_samples where id = p_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That sample wasn''t found.' using errcode = 'P0002';
  end if;
  if s.status <> 'pending' then
    raise exception 'This sample''s result is already recorded.' using errcode = '22023';
  end if;
  if coalesce(v_outcome, '') not in ('passed', 'failed', 'cancelled') then
    raise exception 'Say whether the sample passed or failed.' using errcode = '22023';
  end if;
  if v_outcome = 'cancelled' then
    if nullif(btrim(coalesce(p_data->>'notes', '')), '') is null then
      raise exception 'Say why the sample is cancelled.' using errcode = '22023';
    end if;
  elsif v_result is null then
    raise exception 'Enter the result.' using errcode = '22023';
  end if;
  if v_severity is not null and v_severity not in ('critical', 'major', 'minor', 'observation') then
    raise exception 'Severity is critical, major, minor or observation.' using errcode = '22023';
  end if;
  update public.forge_sanitation_samples set status = v_outcome, result = v_result, result_units = nullif(btrim(coalesce(p_data->>'result_units', '')), ''),
    detection_limit = nullif(btrim(coalesce(p_data->>'detection_limit', '')), ''), result_at = case when v_outcome <> 'cancelled' then now() end,
    result_by = p_actor_user_id, notes = coalesce(nullif(btrim(coalesce(p_data->>'notes', '')), ''), notes),
    photos = public.forge_sanitation_photo_paths(p_data->'photos', p_organization_id || '/reports/' || p_actor_user_id || '/'), updated_at = now()
  where id = p_id;
  if v_outcome = 'failed' then
    select coalesce(bool_or(is_food_contact), false) into v_food from public.forge_sanitation_zones where id = s.zone_id;
    v_severity := coalesce(v_severity, case when v_food then 'critical' else 'major' end);
    v_finding := public.forge_sanitation_finding_from(p_organization_id, p_actor_user_id, 'sample', s.id, s.location_id, s.area_id, 'environmental',
      'Environmental sample failed: ' || s.sample_number || coalesce(' (' || s.test_name || ')', ''),
      s.sample_point || ': ' || v_result || coalesce(' ' || nullif(btrim(coalesce(p_data->>'result_units', '')), ''), '') || coalesce(' at ' || s.laboratory, ''),
      v_severity, null);
    update public.forge_sanitation_samples set finding_id = (v_finding->>'id')::uuid where id = p_id;
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'sample', p_id, v_outcome,
    case v_outcome when 'passed' then 'Passed: ' || v_result when 'failed' then 'Failed: ' || v_result || '; finding ' || (v_finding->>'finding_number')
      else 'Cancelled' end, p_actor_user_id);
  return jsonb_build_object('status', v_outcome, 'finding_id', v_finding->>'id', 'finding_number', v_finding->>'finding_number', 'severity', v_severity,
    'sample_number', s.sample_number, 'location_id', s.location_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards (replace 30b's to cover the new tables)
-- ---------------------------------------------------------------------------

create or replace function public.forge_sanitation_record_guard()
returns trigger
language plpgsql
as $$
declare
  n jsonb;
  o jsonb := to_jsonb(old);
  k text;
begin
  if tg_op = 'DELETE' then
    raise exception 'Sanitation records are kept; they can''t be deleted.' using errcode = '42501';
  end if;
  n := to_jsonb(new);
  if tg_table_name = 'forge_sanitation_inspections' and o->>'status' <> 'in_progress' then
    raise exception 'A % inspection can''t be changed.', o->>'status' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sanitation_dust' and (n - 'finding_id') <> (o - 'finding_id') then
    raise exception 'Dust measurements are kept as recorded.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sanitation_pest_checks' and (n - 'finding_id') <> (o - 'finding_id') then
    raise exception 'Pest checks are kept as recorded.' using errcode = '42501';
  end if;
  if tg_table_name in ('forge_sanitation_activity', 'forge_sanitation_verifications') then
    raise exception 'Sanitation % are kept as recorded.', case when tg_table_name = 'forge_sanitation_activity' then 'activity entries' else 'verifications' end using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sanitation_tasks' and o->>'status' in ('verified', 'closed', 'cancelled') then
    raise exception 'A % cleaning task can''t be changed.', replace(o->>'status', '_', ' ') using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sanitation_air_requests' and o->>'status' in ('verified', 'denied', 'cancelled') then
    raise exception 'A % compressed-air request can''t be changed.', o->>'status' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sanitation_spills' and o->>'status' = 'closed' then
    raise exception 'A closed spill can''t be changed.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sanitation_concerns' and o->>'status' in ('resolved', 'dismissed', 'converted') then
    raise exception 'A % concern can''t be changed.', o->>'status' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sanitation_samples' and o->>'status' <> 'pending' and (n - 'finding_id') <> (o - 'finding_id') then
    raise exception 'A sample''s result is kept as recorded.' using errcode = '42501';
  end if;
  if tg_table_name in ('forge_sanitation_spills', 'forge_sanitation_concerns', 'forge_sanitation_samples') then
    foreach k in array array['spill_number', 'concern_number', 'sample_number', 'location_id', 'reported_by', 'reported_at', 'collected_by', 'created_at'] loop
      if n->k is distinct from o->k then
        raise exception 'A report''s number, location and reporter are kept as recorded.' using errcode = '42501';
      end if;
    end loop;
  end if;
  if tg_table_name = 'forge_sanitation_findings' then
    foreach k in array array['finding_number', 'inspection_id', 'dust_id', 'location_id', 'severity', 'question_key', 'category', 'created_at'] loop
      if n->k is distinct from o->k then
        raise exception 'A finding''s number, source, location and severity are kept as recorded.' using errcode = '42501';
      end if;
    end loop;
    if o->>'source_id' is not null and (n->'source_id' is distinct from o->'source_id' or n->'source_type' is distinct from o->'source_type') then
      raise exception 'A finding''s number, source, location and severity are kept as recorded.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.forge_sanitation_company_guard()
returns trigger
language plpgsql
as $$
declare
  j jsonb := to_jsonb(new);
  v_org uuid := new.organization_id;
  v_location uuid := nullif(j->>'location_id', '')::uuid;
  v_ok boolean := true;
begin
  if tg_table_name = 'forge_sanitation_templates' then
    if j->>'copied_from_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_templates where id = (j->>'copied_from_id')::uuid and (organization_id is null or organization_id = v_org));
    end if;
  else
    if v_location is not null then
      v_ok := exists (select 1 from public.locations where id = v_location and organization_id = v_org);
    end if;
    if v_ok and j->>'zone_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_zones where id = (j->>'zone_id')::uuid and organization_id = v_org and location_id = v_location);
    end if;
    if v_ok and j->>'area_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_areas where id = (j->>'area_id')::uuid and organization_id = v_org and location_id = v_location);
    end if;
    if v_ok and j->>'inspection_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_inspections where id = (j->>'inspection_id')::uuid and organization_id = v_org and location_id = v_location);
    end if;
    if v_ok and j->>'template_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_templates where id = (j->>'template_id')::uuid and (organization_id is null or organization_id = v_org));
    end if;
    if v_ok and j->>'dust_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_dust where id = (j->>'dust_id')::uuid and organization_id = v_org);
    end if;
    if v_ok and j->>'finding_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_findings where id = (j->>'finding_id')::uuid and organization_id = v_org);
    end if;
    if v_ok and j->>'remeasurement_of_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_dust where id = (j->>'remeasurement_of_id')::uuid and organization_id = v_org);
    end if;
    if v_ok and j->>'capa_id' is not null then
      v_ok := exists (select 1 from public.forge_corrective_actions where id = (j->>'capa_id')::uuid and organization_id = v_org);
    end if;
    if v_ok and j->>'chemical_id' is not null then
      v_ok := exists (select 1 from public.forge_chemicals where id = (j->>'chemical_id')::uuid and organization_id = v_org);
    end if;
    if v_ok and j->>'schedule_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_schedules where id = (j->>'schedule_id')::uuid and organization_id = v_org and location_id = v_location);
    end if;
    if v_ok and j->>'task_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_tasks where id = (j->>'task_id')::uuid and organization_id = v_org and location_id = v_location);
    end if;
    if v_ok and j->>'device_id' is not null then
      v_ok := exists (select 1 from public.forge_sanitation_pest_devices where id = (j->>'device_id')::uuid and organization_id = v_org and location_id = v_location);
    end if;
    if v_ok and j->>'asset_id' is not null then
      v_ok := exists (select 1 from public.forge_assets where id = (j->>'asset_id')::uuid and organization_id = v_org);
    end if;
    if v_ok and j->>'loto_procedure_id' is not null then
      v_ok := exists (select 1 from public.forge_loto_procedures where id = (j->>'loto_procedure_id')::uuid and organization_id = v_org);
    end if;
    if v_ok and j->>'assigned_personnel_id' is not null then
      v_ok := exists (select 1 from public.forge_personnel where id = (j->>'assigned_personnel_id')::uuid and organization_id = v_org);
    end if;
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
  foreach v_t in array array['forge_sanitation_spills','forge_sanitation_concerns','forge_sanitation_pest_devices','forge_sanitation_pest_checks','forge_sanitation_samples']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_workflow', v_t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_sanitation_workflow_guard()', v_t || '_workflow', v_t);
    execute format('drop trigger if exists %I on public.%I', v_t || '_company', v_t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_sanitation_company_guard()', v_t || '_company', v_t);
    execute format('drop trigger if exists %I on public.%I', v_t || '_record', v_t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.forge_sanitation_record_guard()', v_t || '_record', v_t);
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on public.%I from anon, authenticated', v_t);
    execute format('grant all on public.%I to service_role', v_t);
  end loop;
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_sanitation_place(uuid, uuid, uuid)',
    'forge_sanitation_finding_from(uuid, uuid, text, uuid, uuid, uuid, text, text, text, text, text[])',
    'forge_sanitation_spill_report(uuid, uuid, jsonb)',
    'forge_sanitation_spill_move(uuid, uuid, uuid, text, text)',
    'forge_sanitation_spill_finding(uuid, uuid, uuid, text)',
    'forge_sanitation_concern_report(uuid, uuid, jsonb)',
    'forge_sanitation_concern_move(uuid, uuid, uuid, text, text, text)',
    'forge_sanitation_pest_device_save(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_pest_device_archive(uuid, uuid, uuid)',
    'forge_sanitation_pest_severity(text, boolean, boolean)',
    'forge_sanitation_pest_check(uuid, uuid, jsonb)',
    'forge_sanitation_sample_collect(uuid, uuid, jsonb)',
    'forge_sanitation_sample_result(uuid, uuid, uuid, jsonb)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_sanitation_record_guard() from public, anon, authenticated;
revoke all on function public.forge_sanitation_company_guard() from public, anon, authenticated;

update public.forge_permission_registry
set description = 'Run sanitation inspections, record findings, dust measurements, pest checks and environmental samples, work findings through to closed, and review concern reports.', updated_at = now()
where permission_key = 'sanitation.inspect';

update public.forge_permission_registry
set description = 'Start and complete cleaning tasks, request compressed air, report spills and concerns, and clean up spills.', updated_at = now()
where permission_key = 'sanitation.clean';

update public.forge_permission_registry
set description = 'Verify completed cleaning (pass or reclean), check areas after compressed-air cleaning, and verify and close spills.', updated_at = now()
where permission_key = 'sanitation.verify';

update public.forge_permission_registry
set description = 'Set up facility profiles, zones, areas, the master sanitation schedule, sanitation chemicals and pest devices, and approve compressed-air cleaning. At company-wide scope, also the company''s checklists.', updated_at = now()
where permission_key = 'sanitation.manage';

-- ---------------------------------------------------------------------------
-- QR stickers for sanitation areas and pest devices (the shared QR module; scan menu only)
-- ---------------------------------------------------------------------------

alter table public.forge_qr_codes drop constraint if exists forge_qr_codes_target_type_check;
alter table public.forge_qr_codes
  add constraint forge_qr_codes_target_type_check check (target_type in ('asset','location','form','vehicle','area','warehouse_rack','warehouse_dock','mfg_line','supply_station','sanitation_area','pest_device'));

create or replace function public.forge_guard_qr_target()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_ok boolean;
begin
  if new.target_type = 'asset' then
    if not exists (select 1 from public.forge_assets where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target asset does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'location' then
    if not exists (select 1 from public.locations where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target location does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'form' then
    if not exists (select 1 from public.forge_form_templates where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target form does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'vehicle' then
    if not exists (select 1 from public.forge_fleet_vehicles where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target vehicle does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'area' then
    if to_regclass('public.forge_areas') is null then
      raise exception 'QR target area does not belong to this company.' using errcode = '23503';
    end if;
    execute 'select exists (select 1 from public.forge_areas where id = $1 and organization_id = $2)' into v_ok using new.target_id, new.organization_id;
    if not v_ok then
      raise exception 'QR target area does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'warehouse_rack' then
    if not exists (select 1 from public.forge_warehouse_racks where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target rack does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'warehouse_dock' then
    if not exists (select 1 from public.forge_warehouse_docks where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target dock door does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'mfg_line' then
    if not exists (select 1 from public.forge_mfg_lines where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target production line does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'supply_station' then
    if not exists (select 1 from public.forge_supply_stations where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target supply request station does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'sanitation_area' then
    if not exists (select 1 from public.forge_sanitation_areas where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target sanitation area does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'pest_device' then
    if not exists (select 1 from public.forge_sanitation_pest_devices where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target pest device does not belong to this company.' using errcode = '23503';
    end if;
  end if;

  return new;
end;
$$;
