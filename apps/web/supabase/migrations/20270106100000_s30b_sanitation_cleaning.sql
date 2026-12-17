-- Port slice 30b: Sanitation cleaning (master sanitation schedule, cleaning tasks, verifications, sanitation chemicals
-- and compressed-air cleaning requests).
--
-- 1.0 (industrial_sanitation_master_schedule, _cleaning_tasks, _verifications, _chemicals, _compressed_air_requests):
--   * A master schedule entry has a frequency (hourly, shift, daily, weekly, biweekly, monthly, quarterly, semiannual,
--     annual) and a next due time. Generating due tasks made one cleaning task (CLN-) per due entry and moved the next
--     due time on by one period.
--   * A task went scheduled -> in progress -> completed, then awaiting verification (or closed without one). A
--     verification passed (verified) or failed (reclean required). With independent verification on the facility
--     profile, the cleaner could not verify their own task.
--   * Sanitation chemicals were a separate list (name, manufacturer, SDS, concentration, contact time, method,
--     food-contact approval, approved and restricted areas).
--   * A compressed-air cleaning request (CAIR-) could be approved only with the equipment status, ignition sources and
--     other ignition controls confirmed (OSHA 1910.272(j)(3): blowdown only when ignition sources in the area are shut
--     down or controlled). Approved -> completed -> verified, or denied.
--
-- What 2.0 changes:
--   * Sanitation chemicals point at the Chemical Safety catalog (slice 22, forge_chemicals) instead of keeping a second
--     list: only approved (or, at their allowed locations, restricted) chemicals can be added, and the sanitation entry
--     keeps the use details. A food-contact task can only record food-contact approved chemicals, and a chemical can be
--     kept out of chosen areas.
--   * Generating doesn't pile up: a schedule with a task still open gets no second one, and the next due time moves
--     past now (skipping missed periods) rather than one period at a time. Generating runs every hour (cron) and on demand.
--   * A task needing lockout can't be started until the cleaner confirms the energy is isolated (the schedule can name
--     the LOTO procedure). Completing needs the cleaner's signature.
--   * 1.0 set a passed task to verified and then immediately to closed; 2.0 keeps it verified. A failed verification
--     needs notes, sends the task back for a reclean and can record a finding.
--   * Two 1.0 permissions come back: sanitation.clean (cleaning tasks, compressed-air requests) and sanitation.verify
--     (verifications, signing off compressed-air cleaning).
--
-- Changes only inside the functions below (they set forge.sanitation_workflow).

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

alter table public.forge_sanitation_activity drop constraint if exists forge_sanitation_activity_subject_type_check;
alter table public.forge_sanitation_activity add constraint forge_sanitation_activity_subject_type_check
  check (subject_type in ('zone', 'area', 'template', 'profile', 'inspection', 'finding', 'dust', 'chemical', 'schedule', 'task', 'verification', 'air'));

-- A Chemical Safety catalog chemical approved for sanitation use, with how it is used.
create table if not exists public.forge_sanitation_chemicals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  chemical_id uuid not null references public.forge_chemicals(id) on delete restrict,
  purpose text not null default 'cleaner' check (purpose in ('cleaner', 'sanitizer', 'disinfectant', 'degreaser', 'other')),
  concentration text check (concentration is null or char_length(concentration) <= 120),
  application_method text check (application_method is null or char_length(application_method) <= 200),
  contact_time text check (contact_time is null or char_length(contact_time) <= 120),
  food_contact_approved boolean not null default false,
  restricted_area_ids uuid[] not null default '{}',
  notes text check (notes is null or char_length(notes) <= 2000),
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_sanitation_chemicals_one_idx on public.forge_sanitation_chemicals (organization_id, chemical_id) where archived_at is null;

-- Master sanitation schedule.
create table if not exists public.forge_sanitation_schedules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete cascade,
  zone_id uuid references public.forge_sanitation_zones(id) on delete restrict,
  area_id uuid references public.forge_sanitation_areas(id) on delete restrict,
  asset_id uuid references public.forge_assets(id) on delete set null,
  loto_procedure_id uuid references public.forge_loto_procedures(id) on delete set null,
  title text not null check (char_length(title) between 1 and 300),
  procedure text check (procedure is null or char_length(procedure) <= 8000),
  frequency text not null default 'daily' check (frequency in ('hourly', 'shift', 'daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'semiannual', 'annual')),
  cleaning_method text check (cleaning_method is null or char_length(cleaning_method) <= 200),
  assigned_personnel_id uuid references public.forge_personnel(id) on delete set null,
  estimated_minutes integer check (estimated_minutes is null or estimated_minutes between 1 and 10080),
  requires_shutdown boolean not null default false,
  requires_loto boolean not null default false,
  confined_space boolean not null default false,
  ppe text[] not null default '{}',
  chemical_ids uuid[] not null default '{}',
  tools text[] not null default '{}',
  food_contact boolean not null default false,
  allergen_concern boolean not null default false,
  dust_hazard boolean not null default false,
  verification_required boolean not null default true,
  verification_method text not null default 'visual' check (verification_method in ('visual', 'atp', 'swab', 'flashlight', 'white_glove', 'other')),
  next_due_at timestamptz not null default now(),
  last_completed_at timestamptz,
  status text not null default 'active' check (status in ('active', 'paused')),
  revision integer not null default 1,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_sanitation_schedules_lists check (cardinality(ppe) <= 30 and cardinality(tools) <= 30 and cardinality(chemical_ids) <= 20)
);

create index if not exists forge_sanitation_schedules_due_idx on public.forge_sanitation_schedules (organization_id, status, next_due_at) where archived_at is null;

create table if not exists public.forge_sanitation_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  task_number text not null,
  schedule_id uuid references public.forge_sanitation_schedules(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete cascade,
  zone_id uuid references public.forge_sanitation_zones(id) on delete restrict,
  area_id uuid references public.forge_sanitation_areas(id) on delete restrict,
  asset_id uuid references public.forge_assets(id) on delete set null,
  loto_procedure_id uuid references public.forge_loto_procedures(id) on delete set null,
  title text not null check (char_length(title) between 1 and 300),
  procedure text check (procedure is null or char_length(procedure) <= 8000),
  due_at timestamptz not null,
  assigned_personnel_id uuid references public.forge_personnel(id) on delete set null,
  status text not null default 'scheduled'
    check (status in ('scheduled', 'in_progress', 'awaiting_verification', 'reclean_required', 'verified', 'closed', 'cancelled')),
  requires_loto boolean not null default false,
  loto_confirmed_at timestamptz,
  food_contact boolean not null default false,
  verification_required boolean not null default true,
  verification_method text not null default 'visual',
  started_at timestamptz,
  started_by uuid references auth.users(id) on delete set null,
  completed_at timestamptz,
  completed_by uuid references auth.users(id) on delete set null,
  chemicals_used jsonb not null default '[]'::jsonb,
  before_photos text[] not null default '{}',
  after_photos text[] not null default '{}',
  issues_found text check (issues_found is null or char_length(issues_found) <= 4000),
  notes text check (notes is null or char_length(notes) <= 4000),
  signature jsonb,
  reclean_count integer not null default 0,
  cancel_reason text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_sanitation_tasks_number unique (organization_id, task_number),
  constraint forge_sanitation_tasks_photos check (cardinality(before_photos) <= 10 and cardinality(after_photos) <= 10),
  constraint forge_sanitation_tasks_done check (status not in ('awaiting_verification', 'verified', 'closed') or (completed_at is not null and signature is not null))
);

create index if not exists forge_sanitation_tasks_status_idx on public.forge_sanitation_tasks (organization_id, location_id, status, due_at);
create index if not exists forge_sanitation_tasks_schedule_idx on public.forge_sanitation_tasks (schedule_id, status);

create table if not exists public.forge_sanitation_verifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  task_id uuid not null references public.forge_sanitation_tasks(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete cascade,
  method text not null check (method in ('visual', 'atp', 'swab', 'flashlight', 'white_glove', 'other')),
  result text not null check (result in ('pass', 'fail')),
  atp_rlu numeric check (atp_rlu is null or atp_rlu >= 0),
  notes text check (notes is null or char_length(notes) <= 4000),
  photos text[] not null default '{}' check (cardinality(photos) <= 10),
  signature jsonb not null,
  finding_id uuid references public.forge_sanitation_findings(id) on delete set null,
  verified_by uuid references auth.users(id) on delete set null,
  verified_at timestamptz not null default now(),
  constraint forge_sanitation_verifications_atp check (method <> 'atp' or atp_rlu is not null),
  constraint forge_sanitation_verifications_fail check (result <> 'fail' or notes is not null)
);

create index if not exists forge_sanitation_verifications_task_idx on public.forge_sanitation_verifications (task_id, verified_at desc);

create table if not exists public.forge_sanitation_air_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_number text not null,
  location_id uuid not null references public.locations(id) on delete cascade,
  area_id uuid references public.forge_sanitation_areas(id) on delete restrict,
  area_description text not null check (char_length(area_description) between 1 and 500),
  reason text check (reason is null or char_length(reason) <= 4000),
  planned_at timestamptz,
  equipment_status_confirmed boolean not null default false,
  ignition_sources_addressed boolean not null default false,
  other_ignition_controlled boolean not null default false,
  ppe_confirmed boolean not null default false,
  area_barricaded boolean not null default false,
  dust_collection_reviewed boolean not null default false,
  status text not null default 'requested' check (status in ('requested', 'approved', 'denied', 'completed', 'verified', 'cancelled')),
  requested_by uuid references auth.users(id) on delete set null,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text check (decision_note is null or char_length(decision_note) <= 2000),
  completed_by uuid references auth.users(id) on delete set null,
  completed_at timestamptz,
  completion_note text check (completion_note is null or char_length(completion_note) <= 2000),
  verified_by uuid references auth.users(id) on delete set null,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_sanitation_air_number unique (organization_id, request_number),
  constraint forge_sanitation_air_approved check (status not in ('approved', 'completed', 'verified')
    or (equipment_status_confirmed and ignition_sources_addressed and other_ignition_controlled))
);

create index if not exists forge_sanitation_air_status_idx on public.forge_sanitation_air_requests (organization_id, location_id, status);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The next time after p_from for a frequency.
create or replace function public.forge_sanitation_advance(p_from timestamptz, p_frequency text)
returns timestamptz
language sql
stable
as $$
  select p_from + case p_frequency
    when 'hourly' then interval '1 hour'
    when 'shift' then interval '8 hours'
    when 'daily' then interval '1 day'
    when 'weekly' then interval '7 days'
    when 'biweekly' then interval '14 days'
    when 'monthly' then interval '1 month'
    when 'quarterly' then interval '3 months'
    when 'semiannual' then interval '6 months'
    when 'annual' then interval '1 year'
    else interval '1 day'
  end;
$$;

-- A signature: { kind: drawn|typed, name, value (png data URL when drawn) }. Raises p_message when missing.
create or replace function public.forge_sanitation_signature(p_sig jsonb, p_actor uuid, p_message text)
returns jsonb
language plpgsql
volatile
as $$
begin
  if p_sig is null or jsonb_typeof(p_sig) <> 'object' or coalesce(p_sig->>'kind', '') not in ('drawn', 'typed')
     or char_length(btrim(coalesce(p_sig->>'name', ''))) not between 1 and 200
     or (p_sig->>'kind' = 'drawn' and (coalesce(p_sig->>'value', '') not like 'data:image/png;base64,%' or char_length(p_sig->>'value') > 400000)) then
    raise exception '%', p_message using errcode = '22023';
  end if;
  return jsonb_build_object('kind', p_sig->>'kind', 'name', btrim(p_sig->>'name'), 'value', case when p_sig->>'kind' = 'drawn' then p_sig->>'value' end,
    'signed_at', now(), 'user_id', p_actor);
end;
$$;

-- Photo paths under one folder of the company's sanitation bucket (at most 10).
create or replace function public.forge_sanitation_photo_paths(p_photos jsonb, p_prefix text)
returns text[]
language plpgsql
immutable
as $$
declare
  v text[] := '{}';
  p text;
begin
  if p_photos is null or jsonb_typeof(p_photos) <> 'array' then
    return v;
  end if;
  for p in select value from jsonb_array_elements_text(p_photos) loop
    if p not like p_prefix || '%' or p like '%..%' then
      raise exception 'A photo isn''t one of this record''s uploads.' using errcode = '22023';
    end if;
    v := v || p;
  end loop;
  if cardinality(v) > 10 then
    raise exception 'Up to 10 photos.' using errcode = '22023';
  end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Sanitation chemicals
-- ---------------------------------------------------------------------------

-- p_data: { chemical_id, purpose, concentration, application_method, contact_time, food_contact_approved,
--           restricted_area_ids, notes }
create or replace function public.forge_sanitation_chemical_save(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_sanitation_chemicals;
  v_chemical public.forge_chemicals;
  v_chemical_id uuid := nullif(p_data->>'chemical_id', '')::uuid;
  v_areas uuid[] := coalesce((select array_agg(value::uuid) from jsonb_array_elements_text(coalesce(p_data->'restricted_area_ids', '[]'::jsonb))), '{}');
  v_purpose text := coalesce(nullif(p_data->>'purpose', ''), 'cleaner');
  v_id uuid;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if p_id is not null then
    select * into v from public.forge_sanitation_chemicals where id = p_id and organization_id = p_organization_id for update;
    if not found or v.archived_at is not null then
      raise exception 'That sanitation chemical wasn''t found.' using errcode = 'P0002';
    end if;
    v_chemical_id := v.chemical_id;
  end if;
  select * into v_chemical from public.forge_chemicals where id = v_chemical_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Choose a chemical from the company''s chemical list.' using errcode = '22023';
  end if;
  if p_id is null and v_chemical.status not in ('approved', 'restricted') then
    raise exception '% isn''t approved in Chemical Safety. Approve it there first.', v_chemical.product_name using errcode = '22023';
  end if;
  if v_purpose not in ('cleaner', 'sanitizer', 'disinfectant', 'degreaser', 'other') then
    raise exception 'Purpose is cleaner, sanitizer, disinfectant, degreaser or other.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_areas) a where not exists (select 1 from public.forge_sanitation_areas where id = a and organization_id = p_organization_id)) then
    raise exception 'Choose the company''s own areas.' using errcode = '22023';
  end if;
  if p_id is null then
    if exists (select 1 from public.forge_sanitation_chemicals where organization_id = p_organization_id and chemical_id = v_chemical_id and archived_at is null) then
      raise exception '% is already on the sanitation chemical list.', v_chemical.product_name using errcode = '23505';
    end if;
    insert into public.forge_sanitation_chemicals (organization_id, chemical_id, purpose, concentration, application_method, contact_time,
      food_contact_approved, restricted_area_ids, notes, created_by)
    values (p_organization_id, v_chemical_id, v_purpose, nullif(btrim(coalesce(p_data->>'concentration', '')), ''),
      nullif(btrim(coalesce(p_data->>'application_method', '')), ''), nullif(btrim(coalesce(p_data->>'contact_time', '')), ''),
      coalesce((p_data->>'food_contact_approved')::boolean, false), v_areas, nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id)
    returning id into v_id;
    perform public.forge_sanitation_log(p_organization_id, 'chemical', v_id, 'created', v_chemical.product_name || ' added for sanitation use', p_actor_user_id);
  else
    update public.forge_sanitation_chemicals set
      purpose = v_purpose,
      concentration = nullif(btrim(coalesce(p_data->>'concentration', '')), ''),
      application_method = nullif(btrim(coalesce(p_data->>'application_method', '')), ''),
      contact_time = nullif(btrim(coalesce(p_data->>'contact_time', '')), ''),
      food_contact_approved = coalesce((p_data->>'food_contact_approved')::boolean, false),
      restricted_area_ids = v_areas,
      notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''),
      updated_at = now()
    where id = p_id;
    v_id := p_id;
    perform public.forge_sanitation_log(p_organization_id, 'chemical', v_id, 'updated', v_chemical.product_name || ' sanitation use updated', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

create or replace function public.forge_sanitation_chemical_archive(p_organization_id uuid, p_actor_user_id uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if exists (select 1 from public.forge_sanitation_schedules where organization_id = p_organization_id and archived_at is null and p_id = any (chemical_ids)) then
    raise exception 'Schedules still use this chemical. Take it off them first.' using errcode = '23503';
  end if;
  update public.forge_sanitation_chemicals set archived_at = now(), updated_at = now()
  where id = p_id and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'That sanitation chemical wasn''t found.' using errcode = 'P0002';
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'chemical', p_id, 'archived', 'Removed from sanitation use', p_actor_user_id);
end;
$$;

-- Problems with chemicals for a use: not on the active list, not food-contact approved for food-contact work, kept out of
-- the area, or (restricted in Chemical Safety) not allowed at the location. Empty when fine.
create or replace function public.forge_sanitation_chemicals_problem(p_organization_id uuid, p_ids uuid[], p_location_id uuid, p_area_id uuid, p_food_contact boolean)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r record;
begin
  for r in
    select i as want, s.id, s.archived_at, s.food_contact_approved, s.restricted_area_ids, c.product_name, c.status, c.allowed_location_ids
    from unnest(coalesce(p_ids, '{}')) i
    left join public.forge_sanitation_chemicals s on s.id = i and s.organization_id = p_organization_id
    left join public.forge_chemicals c on c.id = s.chemical_id
  loop
    if r.id is null or r.archived_at is not null then
      return 'Choose chemicals from the sanitation chemical list.';
    end if;
    if r.status not in ('approved', 'restricted') then
      return r.product_name || ' is no longer approved in Chemical Safety.';
    end if;
    if r.status = 'restricted' and cardinality(r.allowed_location_ids) > 0 and not (p_location_id = any (r.allowed_location_ids)) then
      return r.product_name || ' isn''t approved for this location.';
    end if;
    if p_food_contact and not r.food_contact_approved then
      return r.product_name || ' isn''t approved for food-contact surfaces.';
    end if;
    if p_area_id is not null and p_area_id = any (r.restricted_area_ids) then
      return r.product_name || ' is kept out of this area.';
    end if;
  end loop;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- Master sanitation schedule
-- ---------------------------------------------------------------------------

-- p_data: { location_id, zone_id, area_id, asset_id, loto_procedure_id, title, procedure, frequency, cleaning_method,
--           assigned_personnel_id, estimated_minutes, requires_shutdown, requires_loto, confined_space, ppe[], chemical_ids[],
--           tools[], food_contact, allergen_concern, dust_hazard, verification_required, verification_method, next_due_at, status }
create or replace function public.forge_sanitation_schedule_save(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_sanitation_schedules;
  v_area public.forge_sanitation_areas;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_zone uuid := nullif(p_data->>'zone_id', '')::uuid;
  v_asset uuid := nullif(p_data->>'asset_id', '')::uuid;
  v_loto uuid := nullif(p_data->>'loto_procedure_id', '')::uuid;
  v_person uuid := nullif(p_data->>'assigned_personnel_id', '')::uuid;
  v_frequency text := coalesce(nullif(p_data->>'frequency', ''), 'daily');
  v_method text := coalesce(nullif(p_data->>'verification_method', ''), 'visual');
  v_status text := coalesce(nullif(p_data->>'status', ''), 'active');
  v_chemicals uuid[] := coalesce((select array_agg(distinct value::uuid) from jsonb_array_elements_text(coalesce(p_data->'chemical_ids', '[]'::jsonb))), '{}');
  v_ppe text[] := coalesce((select array_agg(left(btrim(value), 100)) from jsonb_array_elements_text(coalesce(p_data->'ppe', '[]'::jsonb)) where btrim(value) <> ''), '{}');
  v_tools text[] := coalesce((select array_agg(left(btrim(value), 100)) from jsonb_array_elements_text(coalesce(p_data->'tools', '[]'::jsonb)) where btrim(value) <> ''), '{}');
  v_food boolean := coalesce((p_data->>'food_contact')::boolean, false);
  v_minutes integer := nullif(p_data->>'estimated_minutes', '')::integer;
  v_problem text;
  v_id uuid;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if p_id is not null then
    select * into v from public.forge_sanitation_schedules where id = p_id and organization_id = p_organization_id for update;
    if not found or v.archived_at is not null then
      raise exception 'That schedule entry wasn''t found.' using errcode = 'P0002';
    end if;
    v_location := v.location_id;
  end if;
  if nullif(p_data->>'area_id', '') is not null then
    select * into v_area from public.forge_sanitation_areas where id = (p_data->>'area_id')::uuid and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'That area wasn''t found.' using errcode = 'P0002';
    end if;
    if p_id is null then
      v_location := v_area.location_id;
    elsif v_area.location_id <> v_location then
      raise exception 'Choose an area at the schedule''s location.' using errcode = '22023';
    end if;
    v_zone := coalesce(v_zone, v_area.zone_id);
  end if;
  perform public.forge_sanitation_location_ok(p_organization_id, v_location);
  if v_zone is not null and not exists (select 1 from public.forge_sanitation_zones where id = v_zone and organization_id = p_organization_id and location_id = v_location and archived_at is null) then
    raise exception 'Choose a zone at the schedule''s location.' using errcode = '22023';
  end if;
  if v_zone is not null and exists (select 1 from public.forge_sanitation_zones where id = v_zone and is_food_contact) then
    v_food := true;
  end if;
  if nullif(btrim(coalesce(p_data->>'title', '')), '') is null then
    raise exception 'Say what is cleaned in a title.' using errcode = '22023';
  end if;
  if v_frequency not in ('hourly', 'shift', 'daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'semiannual', 'annual') then
    raise exception 'Choose how often it is cleaned.' using errcode = '22023';
  end if;
  if v_method not in ('visual', 'atp', 'swab', 'flashlight', 'white_glove', 'other') then
    raise exception 'Choose a verification method.' using errcode = '22023';
  end if;
  if v_status not in ('active', 'paused') then
    raise exception 'A schedule entry is active or paused.' using errcode = '22023';
  end if;
  if v_minutes is not null and v_minutes not between 1 and 10080 then
    raise exception 'The estimated time is 1 minute to 7 days.' using errcode = '22023';
  end if;
  if v_asset is not null and not exists (select 1 from public.forge_assets where id = v_asset and organization_id = p_organization_id and (location_id is null or location_id = v_location)) then
    raise exception 'Choose equipment at the schedule''s location.' using errcode = '22023';
  end if;
  if v_loto is not null and not exists (select 1 from public.forge_loto_procedures where id = v_loto and organization_id = p_organization_id) then
    raise exception 'Choose one of the company''s LOTO procedures.' using errcode = '22023';
  end if;
  if v_loto is not null and not coalesce((p_data->>'requires_loto')::boolean, false) then
    raise exception 'A LOTO procedure is named, so lockout is required: tick "Lockout required".' using errcode = '22023';
  end if;
  if v_person is not null and not exists (select 1 from public.forge_personnel where id = v_person and organization_id = p_organization_id and archived_at is null) then
    raise exception 'Choose one of the company''s people.' using errcode = '22023';
  end if;
  v_problem := public.forge_sanitation_chemicals_problem(p_organization_id, v_chemicals, v_location, v_area.id, v_food);
  if v_problem is not null then
    raise exception '%', v_problem using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.forge_sanitation_schedules (organization_id, location_id, zone_id, area_id, asset_id, loto_procedure_id, title, procedure, frequency,
      cleaning_method, assigned_personnel_id, estimated_minutes, requires_shutdown, requires_loto, confined_space, ppe, chemical_ids, tools, food_contact,
      allergen_concern, dust_hazard, verification_required, verification_method, next_due_at, status, created_by)
    values (p_organization_id, v_location, v_zone, v_area.id, v_asset, v_loto, left(btrim(p_data->>'title'), 300), nullif(btrim(coalesce(p_data->>'procedure', '')), ''),
      v_frequency, nullif(btrim(coalesce(p_data->>'cleaning_method', '')), ''), v_person, v_minutes,
      coalesce((p_data->>'requires_shutdown')::boolean, false), coalesce((p_data->>'requires_loto')::boolean, false), coalesce((p_data->>'confined_space')::boolean, false),
      v_ppe, v_chemicals, v_tools, v_food, coalesce((p_data->>'allergen_concern')::boolean, false), coalesce((p_data->>'dust_hazard')::boolean, false),
      coalesce((p_data->>'verification_required')::boolean, true), v_method, coalesce(nullif(p_data->>'next_due_at', '')::timestamptz, now()), v_status, p_actor_user_id)
    returning id into v_id;
    perform public.forge_sanitation_log(p_organization_id, 'schedule', v_id, 'created', 'Added to the master sanitation schedule: ' || left(btrim(p_data->>'title'), 300), p_actor_user_id);
  else
    update public.forge_sanitation_schedules set
      zone_id = v_zone, area_id = v_area.id, asset_id = v_asset, loto_procedure_id = v_loto, title = left(btrim(p_data->>'title'), 300),
      procedure = nullif(btrim(coalesce(p_data->>'procedure', '')), ''), frequency = v_frequency,
      cleaning_method = nullif(btrim(coalesce(p_data->>'cleaning_method', '')), ''), assigned_personnel_id = v_person, estimated_minutes = v_minutes,
      requires_shutdown = coalesce((p_data->>'requires_shutdown')::boolean, false), requires_loto = coalesce((p_data->>'requires_loto')::boolean, false),
      confined_space = coalesce((p_data->>'confined_space')::boolean, false), ppe = v_ppe, chemical_ids = v_chemicals, tools = v_tools, food_contact = v_food,
      allergen_concern = coalesce((p_data->>'allergen_concern')::boolean, false), dust_hazard = coalesce((p_data->>'dust_hazard')::boolean, false),
      verification_required = coalesce((p_data->>'verification_required')::boolean, true), verification_method = v_method,
      next_due_at = coalesce(nullif(p_data->>'next_due_at', '')::timestamptz, next_due_at), status = v_status,
      revision = revision + case when (procedure is distinct from nullif(btrim(coalesce(p_data->>'procedure', '')), '')) or frequency <> v_frequency
        or chemical_ids is distinct from v_chemicals or requires_loto <> coalesce((p_data->>'requires_loto')::boolean, false) then 1 else 0 end,
      updated_at = now()
    where id = p_id;
    v_id := p_id;
    perform public.forge_sanitation_log(p_organization_id, 'schedule', v_id, 'updated', 'Schedule entry updated', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

create or replace function public.forge_sanitation_schedule_archive(p_organization_id uuid, p_actor_user_id uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if exists (select 1 from public.forge_sanitation_tasks where schedule_id = p_id and status in ('in_progress', 'awaiting_verification', 'reclean_required')) then
    raise exception 'A cleaning task from this entry is still under way. Finish or cancel it first.' using errcode = '23503';
  end if;
  update public.forge_sanitation_schedules set archived_at = now(), updated_at = now()
  where id = p_id and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'That schedule entry wasn''t found.' using errcode = 'P0002';
  end if;
  update public.forge_sanitation_tasks set status = 'cancelled', cancel_reason = 'Schedule entry archived', updated_at = now()
  where schedule_id = p_id and status = 'scheduled';
  perform public.forge_sanitation_log(p_organization_id, 'schedule', p_id, 'archived', 'Taken off the master sanitation schedule', p_actor_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Cleaning tasks
-- ---------------------------------------------------------------------------

create or replace function public.forge_sanitation_task_from(p_schedule public.forge_sanitation_schedules, p_due timestamptz, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_number text := public.forge_sanitation_next_number(p_schedule.organization_id, 'CLN');
begin
  insert into public.forge_sanitation_tasks (organization_id, task_number, schedule_id, location_id, zone_id, area_id, asset_id, loto_procedure_id, title,
    procedure, due_at, assigned_personnel_id, requires_loto, food_contact, verification_required, verification_method, created_by)
  values (p_schedule.organization_id, v_number, p_schedule.id, p_schedule.location_id, p_schedule.zone_id, p_schedule.area_id, p_schedule.asset_id,
    p_schedule.loto_procedure_id, p_schedule.title, p_schedule.procedure, p_due, p_schedule.assigned_personnel_id, p_schedule.requires_loto,
    p_schedule.food_contact, p_schedule.verification_required, p_schedule.verification_method, p_actor)
  returning id into v_id;
  perform public.forge_sanitation_log(p_schedule.organization_id, 'task', v_id, 'created', v_number || ' scheduled: ' || p_schedule.title, p_actor);
  return v_id;
end;
$$;

-- Makes a task for each active schedule entry that is due (next_due_at <= p_now), unless one from it is still open,
-- then moves next_due_at past p_now. p_organization_id null = every company (the hourly cron); p_location_ids null = all
-- of the company's locations. Returns [{ id, task_number, schedule_id, organization_id, location_id, assigned_personnel_id, title, due_at }].
create or replace function public.forge_sanitation_generate_due(p_organization_id uuid, p_actor_user_id uuid, p_location_ids uuid[], p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.forge_sanitation_schedules;
  v_next timestamptz;
  v_id uuid;
  v_out jsonb := '[]'::jsonb;
  v_steps integer;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  for s in
    select * from public.forge_sanitation_schedules
    where archived_at is null and status = 'active' and next_due_at <= p_now
      and (p_organization_id is null or organization_id = p_organization_id)
      and (p_location_ids is null or location_id = any (p_location_ids))
    order by next_due_at
    for update skip locked
  loop
    if not exists (select 1 from public.forge_sanitation_tasks where schedule_id = s.id and status in ('scheduled', 'in_progress', 'awaiting_verification', 'reclean_required')) then
      v_id := public.forge_sanitation_task_from(s, s.next_due_at, p_actor_user_id);
      v_out := v_out || jsonb_build_object('id', v_id, 'task_number', (select task_number from public.forge_sanitation_tasks where id = v_id),
        'schedule_id', s.id, 'organization_id', s.organization_id, 'location_id', s.location_id, 'assigned_personnel_id', s.assigned_personnel_id,
        'title', s.title, 'due_at', s.next_due_at);
    end if;
    v_next := s.next_due_at;
    v_steps := 0;
    while v_next <= p_now and v_steps < 100000 loop
      v_next := public.forge_sanitation_advance(v_next, s.frequency);
      v_steps := v_steps + 1;
    end loop;
    update public.forge_sanitation_schedules set next_due_at = v_next, updated_at = now() where id = s.id;
  end loop;
  return v_out;
end;
$$;

-- A one-off task, or one from a schedule entry ahead of its time. p_data: { schedule_id | location_id, area_id, title,
-- procedure, requires_loto, food_contact, verification_required, verification_method }, due_at, assigned_personnel_id.
create or replace function public.forge_sanitation_task_create(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.forge_sanitation_schedules;
  v_area public.forge_sanitation_areas;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_due timestamptz := coalesce(nullif(p_data->>'due_at', '')::timestamptz, now());
  v_person uuid := nullif(p_data->>'assigned_personnel_id', '')::uuid;
  v_method text := coalesce(nullif(p_data->>'verification_method', ''), 'visual');
  v_food boolean := coalesce((p_data->>'food_contact')::boolean, false);
  v_id uuid;
  v_number text;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if v_person is not null and not exists (select 1 from public.forge_personnel where id = v_person and organization_id = p_organization_id and archived_at is null) then
    raise exception 'Choose one of the company''s people.' using errcode = '22023';
  end if;
  if nullif(p_data->>'schedule_id', '') is not null then
    select * into s from public.forge_sanitation_schedules where id = (p_data->>'schedule_id')::uuid and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'That schedule entry wasn''t found.' using errcode = 'P0002';
    end if;
    if exists (select 1 from public.forge_sanitation_tasks where schedule_id = s.id and status in ('scheduled', 'in_progress', 'awaiting_verification', 'reclean_required')) then
      raise exception 'A task from this entry is already open.' using errcode = '23505';
    end if;
    v_id := public.forge_sanitation_task_from(s, v_due, p_actor_user_id);
    if v_person is not null then
      update public.forge_sanitation_tasks set assigned_personnel_id = v_person where id = v_id;
    end if;
    return v_id;
  end if;
  if nullif(p_data->>'area_id', '') is not null then
    select * into v_area from public.forge_sanitation_areas where id = (p_data->>'area_id')::uuid and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'That area wasn''t found.' using errcode = 'P0002';
    end if;
    v_location := v_area.location_id;
    if v_area.zone_id is not null and exists (select 1 from public.forge_sanitation_zones where id = v_area.zone_id and is_food_contact) then
      v_food := true;
    end if;
  end if;
  perform public.forge_sanitation_location_ok(p_organization_id, v_location);
  if nullif(btrim(coalesce(p_data->>'title', '')), '') is null then
    raise exception 'Say what is cleaned in a title.' using errcode = '22023';
  end if;
  if v_method not in ('visual', 'atp', 'swab', 'flashlight', 'white_glove', 'other') then
    raise exception 'Choose a verification method.' using errcode = '22023';
  end if;
  v_number := public.forge_sanitation_next_number(p_organization_id, 'CLN');
  insert into public.forge_sanitation_tasks (organization_id, task_number, location_id, zone_id, area_id, title, procedure, due_at, assigned_personnel_id,
    requires_loto, food_contact, verification_required, verification_method, created_by)
  values (p_organization_id, v_number, v_location, v_area.zone_id, v_area.id, left(btrim(p_data->>'title'), 300), nullif(btrim(coalesce(p_data->>'procedure', '')), ''),
    v_due, v_person, coalesce((p_data->>'requires_loto')::boolean, false), v_food, coalesce((p_data->>'verification_required')::boolean, true), v_method, p_actor_user_id)
  returning id into v_id;
  perform public.forge_sanitation_log(p_organization_id, 'task', v_id, 'created', v_number || ' created: ' || left(btrim(p_data->>'title'), 300), p_actor_user_id);
  return v_id;
end;
$$;

-- Start (or start a reclean). A task needing lockout needs p_loto_confirmed.
create or replace function public.forge_sanitation_task_start(p_organization_id uuid, p_actor_user_id uuid, p_task_id uuid, p_loto_confirmed boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.forge_sanitation_tasks;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into t from public.forge_sanitation_tasks where id = p_task_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That cleaning task wasn''t found.' using errcode = 'P0002';
  end if;
  if t.status not in ('scheduled', 'reclean_required') then
    raise exception 'Only a scheduled task, or one sent back for a reclean, can be started.' using errcode = '22023';
  end if;
  if t.requires_loto and not coalesce(p_loto_confirmed, false) then
    raise exception 'This cleaning needs lockout. Apply the lockout and confirm the energy is isolated before starting.' using errcode = '22023';
  end if;
  update public.forge_sanitation_tasks set status = 'in_progress', started_at = now(), started_by = p_actor_user_id,
    loto_confirmed_at = case when t.requires_loto then now() else loto_confirmed_at end, updated_at = now()
  where id = p_task_id;
  perform public.forge_sanitation_log(p_organization_id, 'task', p_task_id, 'started',
    case when t.status = 'reclean_required' then 'Reclean started' else 'Cleaning started' end || case when t.requires_loto then ' (lockout confirmed)' else '' end, p_actor_user_id);
end;
$$;

-- p_data: { chemicals_used: [{ id (sanitation chemical), concentration }], before_photos[], after_photos[], issues_found, notes, signature }
create or replace function public.forge_sanitation_task_complete(p_organization_id uuid, p_actor_user_id uuid, p_task_id uuid, p_data jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.forge_sanitation_tasks;
  v_used jsonb := '[]'::jsonb;
  v_ids uuid[] := '{}';
  u jsonb;
  v_problem text;
  v_status text;
  v_prefix text;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into t from public.forge_sanitation_tasks where id = p_task_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That cleaning task wasn''t found.' using errcode = 'P0002';
  end if;
  if t.status <> 'in_progress' then
    raise exception 'Start the task before completing it.' using errcode = '22023';
  end if;
  for u in select value from jsonb_array_elements(coalesce(p_data->'chemicals_used', '[]'::jsonb)) loop
    if nullif(u->>'id', '') is null then
      continue;
    end if;
    v_ids := v_ids || (u->>'id')::uuid;
    v_used := v_used || jsonb_build_object('id', u->>'id', 'concentration', left(nullif(btrim(coalesce(u->>'concentration', '')), ''), 120),
      'name', (select c.product_name from public.forge_sanitation_chemicals s join public.forge_chemicals c on c.id = s.chemical_id where s.id = (u->>'id')::uuid));
  end loop;
  v_problem := public.forge_sanitation_chemicals_problem(p_organization_id, v_ids, t.location_id, t.area_id, t.food_contact);
  if v_problem is not null then
    raise exception '%', v_problem using errcode = '22023';
  end if;
  v_prefix := p_organization_id || '/tasks/' || p_task_id || '/';
  v_status := case when t.verification_required then 'awaiting_verification' else 'closed' end;
  update public.forge_sanitation_tasks set
    status = v_status,
    completed_at = now(),
    completed_by = p_actor_user_id,
    chemicals_used = v_used,
    before_photos = public.forge_sanitation_photo_paths(p_data->'before_photos', v_prefix),
    after_photos = public.forge_sanitation_photo_paths(p_data->'after_photos', v_prefix),
    issues_found = nullif(btrim(coalesce(p_data->>'issues_found', '')), ''),
    notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''),
    signature = public.forge_sanitation_signature(p_data->'signature', p_actor_user_id, 'The cleaner must sign: draw a signature or type their name.'),
    updated_at = now()
  where id = p_task_id;
  if t.schedule_id is not null then
    update public.forge_sanitation_schedules set last_completed_at = now(), updated_at = now() where id = t.schedule_id;
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'task', p_task_id, 'completed',
    case when v_status = 'closed' then 'Cleaning completed and closed (no verification needed)' else 'Cleaning completed; awaiting verification' end, p_actor_user_id);
  return v_status;
end;
$$;

create or replace function public.forge_sanitation_task_cancel(p_organization_id uuid, p_actor_user_id uuid, p_task_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.forge_sanitation_tasks;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into t from public.forge_sanitation_tasks where id = p_task_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That cleaning task wasn''t found.' using errcode = 'P0002';
  end if;
  if t.status not in ('scheduled', 'in_progress', 'reclean_required') then
    raise exception 'Only a task not yet completed can be cancelled.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Say why the task is cancelled.' using errcode = '22023';
  end if;
  update public.forge_sanitation_tasks set status = 'cancelled', cancel_reason = left(btrim(p_reason), 500), updated_at = now() where id = p_task_id;
  perform public.forge_sanitation_log(p_organization_id, 'task', p_task_id, 'cancelled', 'Cancelled: ' || left(btrim(p_reason), 500), p_actor_user_id);
end;
$$;

-- Reassign a task that isn't finished.
create or replace function public.forge_sanitation_task_assign(p_organization_id uuid, p_actor_user_id uuid, p_task_id uuid, p_personnel_id uuid, p_due_at timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.forge_sanitation_tasks;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into t from public.forge_sanitation_tasks where id = p_task_id and organization_id = p_organization_id for update;
  if not found or t.status not in ('scheduled', 'in_progress', 'reclean_required') then
    raise exception 'Only a task not yet completed can be reassigned.' using errcode = '22023';
  end if;
  if p_personnel_id is not null and not exists (select 1 from public.forge_personnel where id = p_personnel_id and organization_id = p_organization_id and archived_at is null) then
    raise exception 'Choose one of the company''s people.' using errcode = '22023';
  end if;
  update public.forge_sanitation_tasks set assigned_personnel_id = p_personnel_id, due_at = coalesce(p_due_at, due_at), updated_at = now() where id = p_task_id;
  perform public.forge_sanitation_log(p_organization_id, 'task', p_task_id, 'assigned', 'Assignment or due time changed', p_actor_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Verifications
-- ---------------------------------------------------------------------------

-- p_data: { method, result (pass|fail), atp_rlu, notes, photos[], signature, finding: { severity, title } (optional, on fail) }
-- Returns { id, status, finding_id }.
create or replace function public.forge_sanitation_verify(p_organization_id uuid, p_actor_user_id uuid, p_task_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.forge_sanitation_tasks;
  v_profile public.forge_sanitation_profiles;
  v_method text := coalesce(nullif(p_data->>'method', ''), 'visual');
  v_result text := p_data->>'result';
  v_rlu numeric := nullif(p_data->>'atp_rlu', '')::numeric;
  v_notes text := nullif(btrim(coalesce(p_data->>'notes', '')), '');
  v_finding jsonb;
  v_finding_id uuid;
  v_id uuid;
  v_status text;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into t from public.forge_sanitation_tasks where id = p_task_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That cleaning task wasn''t found.' using errcode = 'P0002';
  end if;
  if t.status <> 'awaiting_verification' then
    raise exception 'Only a completed task awaiting verification can be verified.' using errcode = '22023';
  end if;
  v_profile := public.forge_sanitation_profile_for(p_organization_id, t.location_id);
  if v_profile.independent_verification and t.completed_by = p_actor_user_id then
    raise exception 'This location needs independent verification: someone other than the cleaner must verify.' using errcode = '42501';
  end if;
  if v_method not in ('visual', 'atp', 'swab', 'flashlight', 'white_glove', 'other') then
    raise exception 'Choose a verification method.' using errcode = '22023';
  end if;
  if coalesce(v_result, '') not in ('pass', 'fail') then
    raise exception 'Say whether the cleaning passed or failed.' using errcode = '22023';
  end if;
  if v_method = 'atp' and (v_rlu is null or v_rlu < 0) then
    raise exception 'Enter the ATP reading (RLU).' using errcode = '22023';
  end if;
  if v_result = 'fail' and v_notes is null then
    raise exception 'Say what still needs cleaning.' using errcode = '22023';
  end if;
  if v_result = 'fail' and jsonb_typeof(p_data->'finding') = 'object' and nullif(p_data->'finding'->>'severity', '') is not null then
    v_finding := public.forge_sanitation_finding_create(p_organization_id, p_actor_user_id, jsonb_build_object(
      'location_id', t.location_id, 'area_id', t.area_id, 'category', 'cleaning',
      'title', coalesce(nullif(btrim(p_data->'finding'->>'title'), ''), 'Cleaning failed verification: ' || t.title),
      'description', t.task_number || ': ' || v_notes, 'severity', p_data->'finding'->>'severity'));
    v_finding_id := (v_finding->>'id')::uuid;
  end if;
  insert into public.forge_sanitation_verifications (organization_id, task_id, location_id, method, result, atp_rlu, notes, photos, signature, finding_id, verified_by)
  values (p_organization_id, p_task_id, t.location_id, v_method, v_result, v_rlu, v_notes,
    public.forge_sanitation_photo_paths(p_data->'photos', p_organization_id || '/tasks/' || p_task_id || '/'),
    public.forge_sanitation_signature(p_data->'signature', p_actor_user_id, 'The verifier must sign: draw a signature or type their name.'),
    v_finding_id, p_actor_user_id)
  returning id into v_id;
  v_status := case when v_result = 'pass' then 'verified' else 'reclean_required' end;
  update public.forge_sanitation_tasks set status = v_status, reclean_count = reclean_count + case when v_result = 'fail' then 1 else 0 end,
    started_at = case when v_result = 'fail' then null else started_at end, updated_at = now()
  where id = p_task_id;
  perform public.forge_sanitation_log(p_organization_id, 'task', p_task_id, 'verified',
    case when v_result = 'pass' then 'Verification passed (' || v_method || ')' else 'Verification failed: reclean required' end, p_actor_user_id);
  return jsonb_build_object('id', v_id, 'status', v_status, 'finding_id', v_finding_id, 'finding_number', v_finding->>'finding_number',
    'completed_by', t.completed_by, 'task_number', t.task_number);
end;
$$;

-- ---------------------------------------------------------------------------
-- Compressed-air cleaning requests
-- ---------------------------------------------------------------------------

-- p_data: { location_id, area_id, area_description, reason, planned_at, the six checks }
create or replace function public.forge_sanitation_air_request(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_area public.forge_sanitation_areas;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_description text := nullif(btrim(coalesce(p_data->>'area_description', '')), '');
  v_id uuid;
  v_number text;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if nullif(p_data->>'area_id', '') is not null then
    select * into v_area from public.forge_sanitation_areas where id = (p_data->>'area_id')::uuid and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'That area wasn''t found.' using errcode = 'P0002';
    end if;
    v_location := v_area.location_id;
    v_description := coalesce(v_description, v_area.name);
  end if;
  perform public.forge_sanitation_location_ok(p_organization_id, v_location);
  if v_description is null then
    raise exception 'Say which area will be blown down.' using errcode = '22023';
  end if;
  v_number := public.forge_sanitation_next_number(p_organization_id, 'CAIR');
  insert into public.forge_sanitation_air_requests (organization_id, request_number, location_id, area_id, area_description, reason, planned_at,
    equipment_status_confirmed, ignition_sources_addressed, other_ignition_controlled, ppe_confirmed, area_barricaded, dust_collection_reviewed, requested_by)
  values (p_organization_id, v_number, v_location, v_area.id, left(v_description, 500), nullif(btrim(coalesce(p_data->>'reason', '')), ''),
    nullif(p_data->>'planned_at', '')::timestamptz,
    coalesce((p_data->>'equipment_status_confirmed')::boolean, false), coalesce((p_data->>'ignition_sources_addressed')::boolean, false),
    coalesce((p_data->>'other_ignition_controlled')::boolean, false), coalesce((p_data->>'ppe_confirmed')::boolean, false),
    coalesce((p_data->>'area_barricaded')::boolean, false), coalesce((p_data->>'dust_collection_reviewed')::boolean, false), p_actor_user_id)
  returning id into v_id;
  perform public.forge_sanitation_log(p_organization_id, 'air', v_id, 'requested', v_number || ' requested: ' || left(v_description, 300), p_actor_user_id);
  return jsonb_build_object('id', v_id, 'request_number', v_number, 'location_id', v_location);
end;
$$;

-- p_action: approve | deny | complete | verify | cancel. p_data: { note, checks (approve may confirm the checks) }
create or replace function public.forge_sanitation_air_move(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_action text, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.forge_sanitation_air_requests;
  v_note text := nullif(btrim(coalesce(p_data->>'note', '')), '');
  v_equipment boolean;
  v_ignition boolean;
  v_other boolean;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into r from public.forge_sanitation_air_requests where id = p_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That compressed-air request wasn''t found.' using errcode = 'P0002';
  end if;
  if p_action = 'approve' then
    if r.status <> 'requested' then
      raise exception 'Only a request waiting for a decision can be approved.' using errcode = '22023';
    end if;
    v_equipment := r.equipment_status_confirmed or coalesce((p_data->>'equipment_status_confirmed')::boolean, false);
    v_ignition := r.ignition_sources_addressed or coalesce((p_data->>'ignition_sources_addressed')::boolean, false);
    v_other := r.other_ignition_controlled or coalesce((p_data->>'other_ignition_controlled')::boolean, false);
    if not (v_equipment and v_ignition and v_other) then
      raise exception 'Compressed air can be approved only once equipment status, ignition sources and other ignition controls are confirmed (OSHA 1910.272(j)(3)).' using errcode = '22023';
    end if;
    update public.forge_sanitation_air_requests set status = 'approved', equipment_status_confirmed = true, ignition_sources_addressed = true,
      other_ignition_controlled = true, decided_by = p_actor_user_id, decided_at = now(), decision_note = v_note, updated_at = now() where id = p_id;
  elsif p_action = 'deny' then
    if r.status <> 'requested' then
      raise exception 'Only a request waiting for a decision can be denied.' using errcode = '22023';
    end if;
    if v_note is null then
      raise exception 'Say why the request is denied.' using errcode = '22023';
    end if;
    update public.forge_sanitation_air_requests set status = 'denied', decided_by = p_actor_user_id, decided_at = now(), decision_note = v_note, updated_at = now() where id = p_id;
  elsif p_action = 'complete' then
    if r.status <> 'approved' then
      raise exception 'Only an approved request can be completed.' using errcode = '22023';
    end if;
    update public.forge_sanitation_air_requests set status = 'completed', completed_by = p_actor_user_id, completed_at = now(), completion_note = v_note, updated_at = now() where id = p_id;
  elsif p_action = 'verify' then
    if r.status <> 'completed' then
      raise exception 'Only completed compressed-air cleaning can be signed off.' using errcode = '22023';
    end if;
    update public.forge_sanitation_air_requests set status = 'verified', verified_by = p_actor_user_id, verified_at = now(), updated_at = now() where id = p_id;
  elsif p_action = 'cancel' then
    if r.status not in ('requested', 'approved') then
      raise exception 'Only a request not yet done can be cancelled.' using errcode = '22023';
    end if;
    update public.forge_sanitation_air_requests set status = 'cancelled', decision_note = coalesce(v_note, decision_note), updated_at = now() where id = p_id;
  else
    raise exception 'Unknown action.' using errcode = '22023';
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'air', p_id, p_action,
    case p_action when 'approve' then 'Approved' when 'deny' then 'Denied: ' || v_note when 'complete' then 'Compressed-air cleaning done'
      when 'verify' then 'Area checked after compressed-air cleaning' else 'Cancelled' end, p_actor_user_id);
  return jsonb_build_object('id', p_id, 'request_number', r.request_number, 'requested_by', r.requested_by, 'location_id', r.location_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards (replace 30a's to cover the new tables)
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
  if tg_table_name in ('forge_sanitation_activity', 'forge_sanitation_verifications') then
    raise exception 'Sanitation % are kept as recorded.', case when tg_table_name = 'forge_sanitation_activity' then 'activity entries' else 'verifications' end using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sanitation_tasks' and o->>'status' in ('verified', 'closed', 'cancelled') then
    raise exception 'A % cleaning task can''t be changed.', replace(o->>'status', '_', ' ') using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sanitation_air_requests' and o->>'status' in ('verified', 'denied', 'cancelled') then
    raise exception 'A % compressed-air request can''t be changed.', o->>'status' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sanitation_findings' then
    foreach k in array array['finding_number', 'inspection_id', 'dust_id', 'location_id', 'severity', 'question_key', 'category', 'created_at'] loop
      if n->k is distinct from o->k then
        raise exception 'A finding''s number, source, location and severity are kept as recorded.' using errcode = '42501';
      end if;
    end loop;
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
  foreach v_t in array array['forge_sanitation_chemicals','forge_sanitation_schedules','forge_sanitation_tasks','forge_sanitation_verifications','forge_sanitation_air_requests']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_workflow', v_t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_sanitation_workflow_guard()', v_t || '_workflow', v_t);
    execute format('drop trigger if exists %I on public.%I', v_t || '_company', v_t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_sanitation_company_guard()', v_t || '_company', v_t);
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on public.%I from anon, authenticated', v_t);
    execute format('grant all on public.%I to service_role', v_t);
  end loop;
  foreach v_t in array array['forge_sanitation_schedules','forge_sanitation_tasks','forge_sanitation_verifications','forge_sanitation_air_requests','forge_sanitation_chemicals']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_record', v_t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.forge_sanitation_record_guard()', v_t || '_record', v_t);
  end loop;
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_sanitation_advance(timestamptz, text)',
    'forge_sanitation_signature(jsonb, uuid, text)',
    'forge_sanitation_photo_paths(jsonb, text)',
    'forge_sanitation_chemical_save(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_chemical_archive(uuid, uuid, uuid)',
    'forge_sanitation_chemicals_problem(uuid, uuid[], uuid, uuid, boolean)',
    'forge_sanitation_schedule_save(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_schedule_archive(uuid, uuid, uuid)',
    'forge_sanitation_task_from(public.forge_sanitation_schedules, timestamptz, uuid)',
    'forge_sanitation_generate_due(uuid, uuid, uuid[], timestamptz)',
    'forge_sanitation_task_create(uuid, uuid, jsonb)',
    'forge_sanitation_task_start(uuid, uuid, uuid, boolean)',
    'forge_sanitation_task_complete(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_task_cancel(uuid, uuid, uuid, text)',
    'forge_sanitation_task_assign(uuid, uuid, uuid, uuid, timestamptz)',
    'forge_sanitation_verify(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_air_request(uuid, uuid, jsonb)',
    'forge_sanitation_air_move(uuid, uuid, uuid, text, jsonb)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_sanitation_record_guard() from public, anon, authenticated;
revoke all on function public.forge_sanitation_company_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions: cleaning and verification (1.0's industrial.sanitation.clean and .verify)
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('sanitation.clean', 'grain_sanitation', 'Do Sanitation Cleaning', 'Start and complete cleaning tasks, and request compressed-air cleaning.', 'Sanitation', 'clean', true, true, 'location', false, false, true, 'normal', 15),
  ('sanitation.verify', 'grain_sanitation', 'Verify Sanitation Cleaning', 'Verify completed cleaning (pass or reclean) and sign off compressed-air cleaning.', 'Sanitation', 'verify', true, true, 'location', false, false, true, 'normal', 25)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

update public.forge_permission_registry
set description = 'Set up facility profiles, zones, areas, the master sanitation schedule and sanitation chemicals, and approve compressed-air cleaning. At company-wide scope, also the company''s checklists.', updated_at = now()
where permission_key = 'sanitation.manage';

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('standard-user', 'sanitation.view', 'location'),
  ('standard-user', 'sanitation.clean', 'location'),
  ('supervisor', 'sanitation.clean', 'location'),
  ('supervisor', 'sanitation.verify', 'location'),
  ('safety-manager', 'sanitation.clean', 'organization'),
  ('safety-manager', 'sanitation.verify', 'organization'),
  ('company-admin', 'sanitation.clean', 'organization'),
  ('company-admin', 'sanitation.verify', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('employee', 'sanitation.view', 'location'),
  ('employee', 'sanitation.clean', 'location'),
  ('supervisor', 'sanitation.clean', 'location'),
  ('supervisor', 'sanitation.verify', 'location'),
  ('location-administrator', 'sanitation.clean', 'location'),
  ('location-administrator', 'sanitation.verify', 'location'),
  ('company-administrator', 'sanitation.clean', 'organization'),
  ('company-administrator', 'sanitation.verify', 'organization'),
  ('company-owner', 'sanitation.clean', 'organization'),
  ('company-owner', 'sanitation.verify', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
