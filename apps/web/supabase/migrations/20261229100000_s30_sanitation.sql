-- Port slice 30a: Grain Facilities Sanitation (setup, inspections, findings and dust).
--
-- 1.0 had a sanitation program for grain elevators and mills (legacy/forge-platform: industrial_sanitation_*,
-- /modules/sanitation). This part carries over its setup (facility profiles, zones, areas, checklist templates and
-- its 19 built-in checklists), sanitation inspections with 1.0's scoring and pre-op release, findings (with recurrence
-- and corrective actions for critical and major ones) and dust measurements against the 1/8 inch priority-area limit
-- (OSHA 29 CFR 1910.272(j)(2)). It fixes what 1.0 got wrong:
--   - Built-in checklists belong to no company and every company can use them (1.0 stored them without a company and
--     its row security then hid them). A company copies one to change it.
--   - An inspection keeps a copy of its checklist, so editing the template later doesn't change it.
--   - Only the checklist's own questions are scored, and the severity comes from the question, not from the browser.
--   - Completing checks every question is answered, every failed one has notes and the inspector signed. 1.0 checked
--     this in the browser only.
--   - A finding is recurring when the same question (or, for findings without one, the same category) failed in the
--     same area within 90 days. 1.0 matched the category only, so one inspection's failures counted each other.
--   - Findings can be started and closed (with a note) and reopened. 1.0 had no screen for it.
--   - Dust is converted with the unit entered and the location's default unit is offered. A dust exceedance notifies
--     the location's sanitation managers (1.0 told only the person who measured it).
--   - Numbers come from a counter per company, kind and year (SAN-2026-000001), not select-then-update.
--   - 1.0's built-in checklists cited 1910.272(i)(2) and (i)(3) for housekeeping; the paragraph is (j).
-- Cleaning schedules, cleaning tasks, verification, chemicals and compressed air (30b), and spills, concerns, pest
-- control, environmental samples, QR codes and reports (30c) follow.
--
-- Every table changes only inside the functions below (they set forge.sanitation_workflow).

-- ---------------------------------------------------------------------------
-- Feature, menu and corrective action source
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('grain_sanitation', 'Sanitation', 'Grain facility sanitation: zones and areas, checklist inspections with pre-op release, findings, corrective actions and dust housekeeping measurements.', 'Operations', 'module', 'enabled', true, true, true, true, false, 192)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'grain_sanitation'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.sanitation', f.id, 'menu', 'Sanitation', 'Sanitation', 'Sanitation inspections, findings and dust housekeeping for grain facilities.', '/sanitation', 'sanitation', 'Compliance Programs', 192, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "sanitation.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'grain_sanitation'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

insert into public.forge_lookup_options (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, v.option_key, v.label, v.description, v.sort_order, true, true
from public.forge_lookup_definitions d
cross join (values
  ('sanitation_finding', 'Sanitation finding', 'Originated from a sanitation inspection finding or a dust housekeeping exceedance (Sanitation).', 150)
) as v(option_key, label, description, sort_order)
where d.lookup_key = 'corrective_actions.source_type'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.forge_sanitation_counters (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null,
  year integer not null,
  last_value integer not null default 0,
  primary key (organization_id, kind, year)
);

-- One facility profile per company location.
create table if not exists public.forge_sanitation_profiles (
  location_id uuid primary key references public.locations(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  facility_types text[] not null default '{}',
  frameworks text[] not null default '{}',
  dust_threshold_in numeric(6, 4) not null default 0.125 check (dust_threshold_in > 0 and dust_threshold_in <= 12),
  dust_unit text not null default 'in' check (dust_unit in ('in', 'mm')),
  independent_verification boolean not null default true,
  notes text check (notes is null or char_length(notes) <= 2000),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_sanitation_profiles_lists check (cardinality(facility_types) <= 30 and cardinality(frameworks) <= 30)
);

create index if not exists forge_sanitation_profiles_org_idx on public.forge_sanitation_profiles (organization_id);

-- Hygienic zones (Z1 food contact to Z4 grounds), per location.
create table if not exists public.forge_sanitation_zones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete cascade,
  code text check (code is null or char_length(code) between 1 and 30),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  description text check (description is null or char_length(description) <= 2000),
  sort_order integer not null default 0,
  is_food_contact boolean not null default false,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_sanitation_zones_code_idx on public.forge_sanitation_zones (location_id, lower(code)) where archived_at is null and code is not null;
create index if not exists forge_sanitation_zones_org_idx on public.forge_sanitation_zones (organization_id, location_id);

-- Areas inspected and cleaned (1.0's sanitation "locations"): a room, line, bin, dock or part of the grounds.
create table if not exists public.forge_sanitation_areas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete cascade,
  zone_id uuid references public.forge_sanitation_zones(id) on delete set null,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  area_type text not null default 'area'
    check (area_type in ('area', 'room', 'line', 'equipment', 'bin_silo', 'pit_tunnel', 'gallery', 'dock', 'warehouse', 'exterior', 'other')),
  building text check (building is null or char_length(building) <= 200),
  floor_area text check (floor_area is null or char_length(floor_area) <= 200),
  is_priority boolean not null default false,
  priority_reason text check (priority_reason is null or char_length(priority_reason) <= 300),
  notes text check (notes is null or char_length(notes) <= 2000),
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_sanitation_areas_org_idx on public.forge_sanitation_areas (organization_id, location_id);

-- Checklist templates. organization_id is null for the built-in checklists every company can use.
-- sections: [{ id, title, questions: [{ id, label, description?, riskLevel: critical|major|minor, regulationRef?,
--             autoFail?, photoRequired?, measurementRequired? }] }]
create table if not exists public.forge_sanitation_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  code text check (code is null or char_length(code) between 1 and 40),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  category text not null default 'general'
    check (category in ('general', 'dust', 'preop', 'gmp', 'pest', 'storage', 'grounds', 'equipment', 'chemical', 'waste', 'sanitary', 'verification', 'spill', 'audit', 'custom')),
  description text check (description is null or char_length(description) <= 2000),
  sections jsonb not null check (jsonb_typeof(sections) = 'array'),
  version integer not null default 1 check (version >= 1),
  sort_order integer not null default 0,
  copied_from_id uuid references public.forge_sanitation_templates(id) on delete set null,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_sanitation_templates_builtin_idx on public.forge_sanitation_templates (code) where organization_id is null;
create unique index if not exists forge_sanitation_templates_code_idx on public.forge_sanitation_templates (organization_id, lower(code)) where organization_id is not null and archived_at is null and code is not null;

-- A sanitation inspection. sections is the checklist as it was when the inspection started.
-- responses: { [question id]: { answer: pass|fail|na, notes?, photos?: [storage path] } }
create table if not exists public.forge_sanitation_inspections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  inspection_number text not null,
  location_id uuid not null references public.locations(id),
  area_id uuid references public.forge_sanitation_areas(id) on delete set null,
  zone_id uuid references public.forge_sanitation_zones(id) on delete set null,
  template_id uuid references public.forge_sanitation_templates(id) on delete set null,
  template_name text not null,
  template_version integer not null,
  category text not null,
  sections jsonb not null,
  title text not null check (char_length(btrim(title)) between 1 and 300),
  is_preop boolean not null default false,
  shift text check (shift is null or char_length(shift) <= 60),
  product_line text check (product_line is null or char_length(product_line) <= 200),
  production_order text check (production_order is null or char_length(production_order) <= 120),
  status text not null default 'in_progress' check (status in ('in_progress', 'completed', 'discarded')),
  responses jsonb not null default '{}'::jsonb check (jsonb_typeof(responses) = 'object'),
  compliance_status text check (compliance_status is null or compliance_status in ('pass', 'fail', 'critical_fail', 'released', 'production_hold')),
  score_percent numeric(5, 1) check (score_percent is null or score_percent between 0 and 100),
  severity_max text check (severity_max is null or severity_max in ('critical', 'major', 'minor', 'observation')),
  failed_count integer not null default 0,
  inspector_user_id uuid references auth.users(id) on delete set null,
  signature jsonb,
  notes text check (notes is null or char_length(notes) <= 4000),
  offline_client_id text check (offline_client_id is null or char_length(offline_client_id) between 8 and 120),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  discarded_at timestamptz,
  discarded_by uuid references auth.users(id) on delete set null,
  discard_reason text check (discard_reason is null or char_length(discard_reason) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, inspection_number),
  constraint forge_sanitation_inspections_done check (
    (status = 'completed') = (completed_at is not null)
    and (status <> 'completed' or (compliance_status is not null and score_percent is not null and signature is not null))
  ),
  constraint forge_sanitation_inspections_discard check ((status = 'discarded') = (discarded_at is not null))
);

create unique index if not exists forge_sanitation_inspections_offline_idx on public.forge_sanitation_inspections (organization_id, offline_client_id) where offline_client_id is not null;
create index if not exists forge_sanitation_inspections_org_idx on public.forge_sanitation_inspections (organization_id, location_id, started_at desc);
create index if not exists forge_sanitation_inspections_area_idx on public.forge_sanitation_inspections (area_id, completed_at desc);

create table if not exists public.forge_sanitation_dust (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  measurement_number text not null,
  location_id uuid not null references public.locations(id),
  area_id uuid references public.forge_sanitation_areas(id) on delete set null,
  inspection_id uuid references public.forge_sanitation_inspections(id) on delete set null,
  surface text check (surface is null or char_length(surface) <= 200),
  measurement_point text check (measurement_point is null or char_length(measurement_point) <= 300),
  depth numeric(10, 4) not null check (depth >= 0 and depth <= 1000),
  unit text not null check (unit in ('in', 'mm')),
  depth_in numeric(10, 4) not null check (depth_in >= 0),
  method text check (method is null or char_length(method) <= 120),
  is_priority boolean not null default false,
  threshold_in numeric(6, 4) not null,
  exceeds boolean not null default false,
  measured_by uuid references auth.users(id) on delete set null,
  measured_at timestamptz not null default now(),
  photos text[] not null default '{}' check (cardinality(photos) <= 10),
  comments text check (comments is null or char_length(comments) <= 2000),
  remeasurement_of_id uuid references public.forge_sanitation_dust(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, measurement_number),
  constraint forge_sanitation_dust_exceeds check (exceeds = (is_priority and depth_in > threshold_in))
);

create index if not exists forge_sanitation_dust_org_idx on public.forge_sanitation_dust (organization_id, location_id, measured_at desc);

create table if not exists public.forge_sanitation_findings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  finding_number text not null,
  location_id uuid not null references public.locations(id),
  area_id uuid references public.forge_sanitation_areas(id) on delete set null,
  zone_id uuid references public.forge_sanitation_zones(id) on delete set null,
  inspection_id uuid references public.forge_sanitation_inspections(id) on delete cascade,
  dust_id uuid references public.forge_sanitation_dust(id) on delete set null,
  question_key text check (question_key is null or char_length(question_key) <= 80),
  category text not null check (char_length(category) between 1 and 40),
  title text not null check (char_length(btrim(title)) between 1 and 300),
  description text check (description is null or char_length(description) <= 4000),
  severity text not null check (severity in ('critical', 'major', 'minor', 'observation')),
  status text not null default 'open' check (status in ('open', 'in_progress', 'closed')),
  regulation_refs text[] not null default '{}',
  photos text[] not null default '{}' check (cardinality(photos) <= 20),
  recurrence_count integer not null default 1 check (recurrence_count >= 1),
  is_recurring boolean not null default false,
  stop_work boolean not null default false,
  product_hold boolean not null default false,
  capa_id uuid references public.forge_corrective_actions(id) on delete set null,
  reported_by uuid references auth.users(id) on delete set null,
  close_note text check (close_note is null or char_length(close_note) <= 2000),
  closed_at timestamptz,
  closed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, finding_number),
  constraint forge_sanitation_findings_closed check ((status = 'closed') = (closed_at is not null) and (status <> 'closed' or close_note is not null)),
  constraint forge_sanitation_findings_recurring check (is_recurring = (recurrence_count >= 2))
);

create index if not exists forge_sanitation_findings_org_idx on public.forge_sanitation_findings (organization_id, location_id, status, severity);
create index if not exists forge_sanitation_findings_area_idx on public.forge_sanitation_findings (area_id, created_at desc);
create index if not exists forge_sanitation_findings_inspection_idx on public.forge_sanitation_findings (inspection_id);

alter table public.forge_sanitation_dust
  add column if not exists finding_id uuid references public.forge_sanitation_findings(id) on delete set null;

create table if not exists public.forge_sanitation_activity (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  subject_type text not null check (subject_type in ('zone', 'area', 'template', 'profile', 'inspection', 'finding', 'dust')),
  subject_id uuid not null,
  action text not null,
  message text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists forge_sanitation_activity_subject_idx on public.forge_sanitation_activity (subject_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.forge_sanitation_today(p_organization_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (now() at time zone coalesce((select nullif(timezone, '') from public.organizations where id = p_organization_id), 'America/Chicago'))::date;
$$;

-- Next number for a kind, per company and year: SAN-2026-000001 (inspections), FND- (findings), DUST- (measurements).
create or replace function public.forge_sanitation_next_number(p_organization_id uuid, p_kind text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_year integer := extract(year from public.forge_sanitation_today(p_organization_id))::integer;
  v_n integer;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  insert into public.forge_sanitation_counters (organization_id, kind, year, last_value) values (p_organization_id, p_kind, v_year, 1)
  on conflict (organization_id, kind, year) do update set last_value = public.forge_sanitation_counters.last_value + 1
  returning last_value into v_n;
  return p_kind || '-' || v_year || '-' || lpad(v_n::text, 6, '0');
end;
$$;

create or replace function public.forge_sanitation_log(p_organization_id uuid, p_subject_type text, p_subject_id uuid, p_action text, p_message text, p_actor uuid, p_metadata jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_sanitation_activity (organization_id, subject_type, subject_id, action, message, actor_user_id, metadata)
  values (p_organization_id, p_subject_type, p_subject_id, p_action, left(p_message, 1000), p_actor, coalesce(p_metadata, '{}'::jsonb));
$$;

create or replace function public.forge_sanitation_location_ok(p_organization_id uuid, p_location_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_location_id is null or not exists (select 1 from public.locations where id = p_location_id and organization_id = p_organization_id) then
    raise exception 'Choose one of the company''s locations.' using errcode = '22023';
  end if;
end;
$$;

-- The dust limit and default unit for a location (1/8 inch and inches without a profile).
create or replace function public.forge_sanitation_profile_for(p_organization_id uuid, p_location_id uuid)
returns public.forge_sanitation_profiles
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.forge_sanitation_profiles;
begin
  select * into v from public.forge_sanitation_profiles where location_id = p_location_id and organization_id = p_organization_id;
  if not found then
    v.location_id := p_location_id;
    v.organization_id := p_organization_id;
    v.facility_types := '{}';
    v.frameworks := '{}';
    v.dust_threshold_in := 0.125;
    v.dust_unit := 'in';
    v.independent_verification := true;
  end if;
  return v;
end;
$$;

-- Problems with a checklist's sections (empty when it is usable). Used by template save and by the tests.
create or replace function public.forge_sanitation_sections_problem(p_sections jsonb)
returns text
language plpgsql
immutable
as $$
declare
  s jsonb;
  q jsonb;
  v_ids text[] := '{}';
  v_total integer := 0;
begin
  if p_sections is null or jsonb_typeof(p_sections) <> 'array' or jsonb_array_length(p_sections) = 0 then
    return 'Add at least one section.';
  end if;
  if jsonb_array_length(p_sections) > 40 then
    return 'A checklist can have up to 40 sections.';
  end if;
  for s in select value from jsonb_array_elements(p_sections) loop
    if jsonb_typeof(s) <> 'object' or char_length(btrim(coalesce(s->>'title', ''))) not between 1 and 200 then
      return 'Every section needs a title (up to 200 characters).';
    end if;
    if jsonb_typeof(s->'questions') is distinct from 'array' or jsonb_array_length(s->'questions') = 0 then
      return format('Section "%s" needs at least one question.', s->>'title');
    end if;
    for q in select value from jsonb_array_elements(s->'questions') loop
      v_total := v_total + 1;
      if coalesce(q->>'id', '') !~ '^[a-z0-9][a-z0-9_-]{0,79}$' then
        return 'Every question needs an id of lowercase letters, numbers, dashes or underscores.';
      end if;
      if (q->>'id') = any (v_ids) then
        return format('Question id "%s" is used twice.', q->>'id');
      end if;
      v_ids := v_ids || (q->>'id');
      if char_length(btrim(coalesce(q->>'label', ''))) not between 1 and 300 then
        return 'Every question needs a label (up to 300 characters).';
      end if;
      if coalesce(q->>'riskLevel', '') not in ('critical', 'major', 'minor') then
        return format('Question "%s" needs a risk level: critical, major or minor.', q->>'label');
      end if;
      if char_length(coalesce(q->>'description', '')) > 2000 or char_length(coalesce(q->>'regulationRef', '')) > 200 then
        return format('Question "%s" has a description or reference that is too long.', q->>'label');
      end if;
    end loop;
  end loop;
  if v_total > 300 then
    return 'A checklist can have up to 300 questions.';
  end if;
  return null;
end;
$$;

-- 1.0's scoring (industrial-sanitation.service.ts), applied to the checklist's own questions:
--   start at 100; a failed critical question (or one marked auto-fail) makes it 0, a major one takes 10, a minor 2.
--   critical_fail with any critical failure; pass at 80 or more with no major failure; otherwise fail.
--   A pre-op inspection is released with no failures and put on production hold with any.
-- Also lists unanswered questions and failed questions without notes, which completion refuses.
create or replace function public.forge_sanitation_score(p_sections jsonb, p_responses jsonb, p_preop boolean)
returns jsonb
language plpgsql
immutable
as $$
declare
  s jsonb;
  q jsonb;
  r jsonb;
  v_answer text;
  v_sev text;
  v_score numeric := 100;
  v_critical boolean := false;
  v_major boolean := false;
  v_rank integer := 0;
  v_max text;
  v_failed jsonb := '[]'::jsonb;
  v_unanswered jsonb := '[]'::jsonb;
  v_no_notes jsonb := '[]'::jsonb;
  v_status text;
begin
  for s in select value from jsonb_array_elements(coalesce(p_sections, '[]'::jsonb)) loop
    for q in select value from jsonb_array_elements(coalesce(s->'questions', '[]'::jsonb)) loop
      r := coalesce(p_responses->(q->>'id'), '{}'::jsonb);
      v_answer := lower(coalesce(r->>'answer', ''));
      if v_answer not in ('pass', 'fail', 'na') then
        v_unanswered := v_unanswered || to_jsonb(q->>'id');
        continue;
      end if;
      continue when v_answer <> 'fail';
      if nullif(btrim(coalesce(r->>'notes', '')), '') is null then
        v_no_notes := v_no_notes || to_jsonb(q->>'id');
      end if;
      v_sev := case when coalesce(q->>'autoFail', 'false') = 'true' then 'critical' else coalesce(q->>'riskLevel', 'minor') end;
      if v_sev not in ('critical', 'major', 'minor') then
        v_sev := 'minor';
      end if;
      if v_sev = 'critical' then
        v_critical := true;
      elsif v_sev = 'major' then
        v_major := true;
        v_score := v_score - 10;
      else
        v_score := v_score - 2;
      end if;
      if (case v_sev when 'critical' then 3 when 'major' then 2 else 1 end) > v_rank then
        v_rank := case v_sev when 'critical' then 3 when 'major' then 2 else 1 end;
        v_max := v_sev;
      end if;
      v_failed := v_failed || jsonb_build_object(
        'question_key', q->>'id',
        'label', q->>'label',
        'section', s->>'title',
        'severity', v_sev,
        'regulation', nullif(q->>'regulationRef', ''),
        'notes', nullif(btrim(coalesce(r->>'notes', '')), ''),
        'photos', case when jsonb_typeof(r->'photos') = 'array' then r->'photos' else '[]'::jsonb end
      );
    end loop;
  end loop;

  if v_critical then
    v_score := 0;
  end if;
  v_score := greatest(0, least(100, v_score));
  v_status := case
    when coalesce(p_preop, false) then case when jsonb_array_length(v_failed) > 0 then 'production_hold' else 'released' end
    when v_critical then 'critical_fail'
    when v_score >= 80 and not v_major then 'pass'
    else 'fail'
  end;

  return jsonb_build_object(
    'score', v_score,
    'compliance_status', v_status,
    'severity_max', v_max,
    'failed', v_failed,
    'unanswered', v_unanswered,
    'no_notes', v_no_notes
  );
end;
$$;

-- How many findings for the same question (or, without one, the same category) in the same area in the last 90
-- days, counting the new one.
create or replace function public.forge_sanitation_recurrence(p_organization_id uuid, p_area_id uuid, p_question_key text, p_category text)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select case when p_area_id is null then 1 else 1 + (
    select count(*)::integer from public.forge_sanitation_findings f
    where f.organization_id = p_organization_id
      and f.area_id = p_area_id
      and f.created_at >= now() - interval '90 days'
      and case when p_question_key is not null then f.question_key = p_question_key else f.question_key is null and f.category = p_category end
  ) end;
$$;

-- Built-in checklists (1.0's BUILTIN_SANITATION_TEMPLATES).
select set_config('forge.sanitation_workflow', 'on', true);

insert into public.forge_sanitation_templates (organization_id, code, name, category, description, sections, sort_order)
select null, v.code, v.name, v.category, v.description, v.sections, v.sort_order
from (values
  ('SAN-DAILY', 'Commercial Grain Storage & Milling Inspection', 'general', 'Advanced housekeeping, cleanliness & pest prevention checklist. Focus: combustible dust controls, milling sanitation, pest perimeter, and silo topside evaluation. Excludes confined space / permits.', $j$[{"id":"housekeeping-dust","title":"1. Housekeeping & Fugitive Combustible Dust Controls","questions":[{"id":"hk-dust-accumulations","label":"Priority Housekeeping Area Dust Accumulations","description":"Verify dust accumulations do not exceed 1/8 inch (3.2 mm) on floor surfaces, elevated ledges, structural beams, conduits, light fixtures, and equipment tops within 35 feet of elevator legs, grinders, and mixers.","riskLevel":"critical","regulationRef":"OSHA 29 CFR 1910.272(j)(2)","autoFail":true,"photoRequired":true,"measurementRequired":true},{"id":"hk-compressed-air","label":"Compressed Air 'Blow Down' Operations","description":"Ensure compressed air utility lines for cleaning are only operated when all machinery in the immediate area is completely de-energized, un-isolated ignition sources are eliminated, and grain transport is halted.","riskLevel":"critical","regulationRef":"OSHA 29 CFR 1910.272(j)(3)","autoFail":true,"photoRequired":true},{"id":"hk-ignition-class-ii","label":"Ignition Source Control & Class II Electrical Systems","description":"Check that all light enclosures, switches, junction boxes, and motors in high-dust zones are completely dust-tight, undamaged, and meet Class II, Division 1 or 2 hazardous location requirements.","riskLevel":"critical","regulationRef":"OSHA 29 CFR 1910.307","autoFail":true,"photoRequired":true},{"id":"hk-dust-collection","label":"Dust Collection System Operational Performance","description":"Examine vacuum hoods, ducts, baghouses, and cyclones. Check for suction drop, blockages, or tears in fabric filters. Ensure collected fine dust is discharged safely outside or to code-compliant bins.","riskLevel":"major","regulationRef":"OSHA 1910.272(m) & NFPA 61","photoRequired":true},{"id":"hk-spilled-grain","label":"Spilled Grain Removal Immediate Action Protocol","description":"Inspect boot pits, dump pits, tunnel floors, and load-out bays. Whole grain or product spillages must be swept and removed immediately to avoid biological decomposition or insect harborages.","riskLevel":"major","regulationRef":"FDA 21 CFR 117.35(a)","photoRequired":true}]},{"id":"milling-sanitation","title":"2. Milling Equipment & Processing Line Mechanical Sanitation","questions":[{"id":"mill-boot-cleanouts","label":"Elevator Leg Boot Cleanouts & Internal Accumulations","description":"Inspect leg boot access panel points. Verify specialized internal sweepers or manuals remove static grain heels daily to prevent product fermentation, mold cakes, or localized insect reproduction.","riskLevel":"major","regulationRef":"FDA 21 CFR 117.40 & OSHA 1910.272","photoRequired":true},{"id":"mill-magnets","label":"Magnetic Separators & Metal Scalper Maintenance","description":"Examine all plate or grate magnets positioned before mill rolls, hammermills, and flakers. Clean off accumulated tramp metal, wires, and magnetic fines to prevent sparks or product contamination.","riskLevel":"major","regulationRef":"FDA 21 CFR 117.80(c)","photoRequired":true},{"id":"mill-chambers","label":"Milling Chambers, Roll Stands, & Sifter Cleanliness","description":"Open de-energized processing lines to inspect roll housings, sifter screens, and purifier decks. Look for 'dead spots' where flour or meal consolidates, goes rancid, or harbors live beetle larvae.","riskLevel":"major","regulationRef":"FDA 21 CFR 117.35(d)","photoRequired":true},{"id":"mill-bearings","label":"Bearing Temperature & Belt Alignment Switch Tests","description":"Verify external surfaces of bearings on legs, head pulleys, and high-speed grinders are clean of insulation dust coats. Check automated sensor logs for alignment and overheat warnings.","riskLevel":"critical","regulationRef":"OSHA 29 CFR 1910.272(q)","photoRequired":true}]},{"id":"pest-perimeter","title":"3. Facility Sanitary Design, Pest Prevention & Perimeter Control","questions":[{"id":"pest-structural","label":"Structural Sealing & Exclusion Infrastructure","description":"Check exterior walls, foundations, eaves, and roofs for holes, cracks, or gaps. Ensure all open vents are covered with 1/4-inch mesh wire screen. Dock doors must have functional weather seals.","riskLevel":"major","regulationRef":"FDA 21 CFR 117.35(c)","photoRequired":true},{"id":"pest-monitoring","label":"Pest Monitoring Stations & Device Mapping","description":"Verify all exterior bait stations and interior multi-catch mechanical rodent traps are intact, mapped, sequentially numbered, and serviced on schedule. Check for signs of active boring beetles.","riskLevel":"major","regulationRef":"FDA 21 CFR 117.35(c)","photoRequired":true},{"id":"pest-vegetation","label":"Sanitary Perimeter Vegetation & Buffer Zone","description":"Ensure a clean 10-to-15-foot gravel or concrete barrier is clear of high weeds, brush, or debris immediately adjacent to storage silos and milling foundations to discourage nesting pests.","riskLevel":"minor","regulationRef":"FDA 21 CFR 117.20(a)","photoRequired":true},{"id":"pest-waste","label":"Waste Disposal, Dumpster Siting, & Screenings Handling","description":"Confirm trash dumpsters and screenings bins are tightly closed, leak-free, and located at least 50-100 feet from primary intake and loadout openings to control vectors and flies.","riskLevel":"major","regulationRef":"FDA 21 CFR 117.35(a)","photoRequired":true}]},{"id":"silo-topside","title":"4. Storage Silo Interiors (Topside Evaluation) & Product Protection","questions":[{"id":"silo-roof","label":"Silo Roof Vents, Hatches, & Weatherproof Seals","description":"From the topside catwalk, verify roof inspection hatches close tightly and gaskets prevent rain or snow ingress. Check that exhaust vent screens are free of matted dust blocks.","riskLevel":"major","regulationRef":"FDA 21 CFR 117.20(b)","photoRequired":true},{"id":"silo-condensation","label":"Upper Wall Condensation & 'Hang-up' Checks","description":"Peer through top inspection ports using explosion-proof lighting. Look for internal wall sweating, overhead mold crusts, or grain bridges ('hang-ups') that cross-contaminate flows.","riskLevel":"major","regulationRef":"FDA 21 CFR 117.80(c)","photoRequired":true},{"id":"silo-aeration","label":"Aeration Fan Intakes & Plenum Chamber Sanitation","description":"Examine ground-level aeration fan housings. Remove any trash, bird droppings, or rodent nests near intakes so ambient air pulled through the grain core stays sanitary and unpolluted.","riskLevel":"major","regulationRef":"FDA 21 CFR 117.35(d)","photoRequired":true}]}]$j$::jsonb, 10),
  ('SAN-DUST', 'Grain Dust Housekeeping Inspection', 'dust', null, $j$[{"id":"surfaces","title":"Dust Accumulation Surfaces","questions":[{"id":"d1","label":"Floors — fugitive grain dust controlled?","riskLevel":"critical","regulationRef":"OSHA 29 CFR 1910.272(j)","measurementRequired":true},{"id":"d2","label":"Beams, rafters, ledges free of heavy accumulation?","riskLevel":"major","photoRequired":true},{"id":"d3","label":"Motors, bearings, and cable trays free of dust?","riskLevel":"major"},{"id":"d4","label":"Conveyors and transfer points sealed / no dust leaks?","riskLevel":"critical","autoFail":true},{"id":"d5","label":"Dust collectors operating and free of abnormal buildup?","riskLevel":"major"}]}]$j$::jsonb, 20),
  ('SAN-ELEV-PRIORITY', 'Grain Elevator Priority Area Dust Inspection', 'dust', 'OSHA priority housekeeping areas — 1/8-inch action level where applicable.', $j$[{"id":"priority","title":"Priority Housekeeping Areas","questions":[{"id":"p1","label":"Floor areas within 35 ft of inside bucket elevators ≤ 1/8 in dust?","riskLevel":"critical","regulationRef":"OSHA 29 CFR 1910.272(j)","autoFail":true,"measurementRequired":true},{"id":"p2","label":"Floors of enclosed grinding equipment areas ≤ 1/8 in dust?","riskLevel":"critical","autoFail":true,"measurementRequired":true},{"id":"p3","label":"Floors of enclosed indoor grain dryer areas ≤ 1/8 in dust?","riskLevel":"critical","autoFail":true,"measurementRequired":true}]}]$j$::jsonb, 30),
  ('SAN-RICE', 'Rice Mill Sanitation Inspection', 'general', null, $j$[{"id":"rice","title":"Rice Mill Sanitation","questions":[{"id":"r1","label":"Milling equipment free of residue and foreign material?","riskLevel":"major"},{"id":"r2","label":"Packaging area sanitary and pest-free?","riskLevel":"major"},{"id":"r3","label":"Allergen / product changeover controls followed?","riskLevel":"critical"}]}]$j$::jsonb, 40),
  ('SAN-GMP', 'Processing Area GMP Inspection', 'gmp', null, $j$[{"id":"gmp","title":"Employee GMP","questions":[{"id":"g1","label":"Appropriate clothing and hygiene practices observed?","riskLevel":"major","regulationRef":"FDA 21 CFR Part 117"},{"id":"g2","label":"No jewelry / personal items in production areas?","riskLevel":"minor"},{"id":"g3","label":"Handwashing stations stocked and used?","riskLevel":"major"},{"id":"g4","label":"No food/drink/tobacco in restricted areas?","riskLevel":"major"}]}]$j$::jsonb, 50),
  ('SAN-WAREHOUSE', 'Warehouse Sanitation Inspection', 'storage', null, $j$[{"id":"wh","title":"Warehouse","questions":[{"id":"w1","label":"Storage areas clean and organized?","riskLevel":"minor"},{"id":"w2","label":"Product off floor / away from walls as required?","riskLevel":"major"},{"id":"w3","label":"No pest evidence in storage?","riskLevel":"critical","photoRequired":true}]}]$j$::jsonb, 60),
  ('SAN-GROUNDS', 'Exterior Grounds Inspection', 'grounds', null, $j$[{"id":"grounds","title":"Plant Grounds","questions":[{"id":"gr1","label":"Grass/weeds controlled; no pest harborage?","riskLevel":"major","regulationRef":"FDA 21 CFR Part 117"},{"id":"gr2","label":"Standing water and drainage acceptable?","riskLevel":"major"},{"id":"gr3","label":"Waste / scrap / litter controlled?","riskLevel":"minor"},{"id":"gr4","label":"Outside storage neat and protected?","riskLevel":"minor"}]}]$j$::jsonb, 70),
  ('SAN-PEST', 'Pest Control Inspection', 'pest', null, $j$[{"id":"pest","title":"Pest Activity","questions":[{"id":"pe1","label":"No rodent activity or droppings?","riskLevel":"critical","regulationRef":"FDA 21 CFR Part 117","photoRequired":true},{"id":"pe2","label":"No insect or bird evidence in food areas?","riskLevel":"critical"},{"id":"pe3","label":"Entry points sealed; screens/doors intact?","riskLevel":"major"},{"id":"pe4","label":"Pest devices inspected and serviceable?","riskLevel":"minor"}]}]$j$::jsonb, 80),
  ('SAN-EQUIP', 'Equipment Sanitation Inspection', 'equipment', null, $j$[{"id":"eq","title":"Equipment Sanitation","questions":[{"id":"eq1","label":"Food-contact surfaces clean and undamaged?","riskLevel":"critical"},{"id":"eq2","label":"No corrosion, damage, or foreign material?","riskLevel":"major"},{"id":"eq3","label":"Guards, covers, and panels properly installed?","riskLevel":"major"}]}]$j$::jsonb, 90),
  ('SAN-PREOP', 'Pre-Operational Inspection', 'preop', null, $j$[{"id":"preop","title":"Pre-Op Release","questions":[{"id":"po1","label":"Equipment clean — no previous product residue?","riskLevel":"critical","autoFail":true},{"id":"po2","label":"No chemical residue on food-contact surfaces?","riskLevel":"critical","autoFail":true},{"id":"po3","label":"No pest evidence or foreign material?","riskLevel":"critical","autoFail":true},{"id":"po4","label":"Tools, rags, and maintenance debris removed?","riskLevel":"major"},{"id":"po5","label":"Area acceptable for production release?","riskLevel":"critical","autoFail":true}]}]$j$::jsonb, 100),
  ('SAN-POST-MAINT', 'Post-Maintenance Sanitation Release', 'preop', null, $j$[{"id":"postm","title":"Post-Maintenance","questions":[{"id":"pm1","label":"Tools, hardware, and metal debris removed?","riskLevel":"critical","autoFail":true},{"id":"pm2","label":"No grease, lubricant, welding, or grinding residue?","riskLevel":"critical"},{"id":"pm3","label":"Guards replaced; area cleanliness verified?","riskLevel":"major"}]}]$j$::jsonb, 110),
  ('SAN-CHEM', 'Chemical Storage Inspection', 'chemical', null, $j$[{"id":"chem","title":"Chemical Sanitation Controls","questions":[{"id":"c1","label":"Chemicals properly labeled with SDS available?","riskLevel":"major","regulationRef":"FDA 21 CFR Part 117"},{"id":"c2","label":"Approved chemicals only; segregation correct?","riskLevel":"major"},{"id":"c3","label":"Secondary containers labeled; no damaged containers?","riskLevel":"minor"},{"id":"c4","label":"Concentrations correct where checked?","riskLevel":"major"}]}]$j$::jsonb, 120),
  ('SAN-WASTE', 'Waste & Disposal Inspection', 'waste', null, $j$[{"id":"waste","title":"Waste","questions":[{"id":"wa1","label":"Trash and product waste controlled?","riskLevel":"minor"},{"id":"wa2","label":"Dumpsters / disposal areas clean; lids closed?","riskLevel":"major"},{"id":"wa3","label":"No overflowing containers or pest attraction?","riskLevel":"major"}]}]$j$::jsonb, 130),
  ('SAN-RESTROOM', 'Restroom / Employee Facility Inspection', 'sanitary', null, $j$[{"id":"rest","title":"Sanitary Facilities","questions":[{"id":"re1","label":"Restrooms clean; soap and towels available?","riskLevel":"major","regulationRef":"FDA 21 CFR Part 117"},{"id":"re2","label":"Handwashing, plumbing, and drainage adequate?","riskLevel":"major"},{"id":"re3","label":"Sewage and wastewater controlled?","riskLevel":"critical"}]}]$j$::jsonb, 140),
  ('SAN-MSS-VERIFY', 'Master Sanitation Verification', 'verification', null, $j$[{"id":"mssv","title":"MSS Verification","questions":[{"id":"mv1","label":"Scheduled MSS tasks completed on time?","riskLevel":"major"},{"id":"mv2","label":"Cleaning documentation complete with signatures?","riskLevel":"minor"},{"id":"mv3","label":"Verification performed independent of cleaner where required?","riskLevel":"major"}]}]$j$::jsonb, 150),
  ('SAN-SPILL-VERIFY', 'Grain Spill Cleanup Verification', 'spill', null, $j$[{"id":"spillv","title":"Spill Cleanup","questions":[{"id":"sv1","label":"Spill fully removed; area dry and safe?","riskLevel":"major"},{"id":"sv2","label":"Root cause addressed or maintenance requested?","riskLevel":"major"},{"id":"sv3","label":"No residual slip or dust hazard?","riskLevel":"critical"}]}]$j$::jsonb, 160),
  ('SAN-MONTHLY-AUDIT', 'Monthly Comprehensive Sanitation Audit', 'audit', null, $j$[{"id":"audit","title":"Monthly Audit","questions":[{"id":"a1","label":"Overall facility sanitation acceptable?","riskLevel":"major"},{"id":"a2","label":"Open critical findings closed or escalated?","riskLevel":"critical"},{"id":"a3","label":"MSS completion ≥ target?","riskLevel":"major"},{"id":"a4","label":"Pest, chemical, and dust programs current?","riskLevel":"major"}]}]$j$::jsonb, 170),
  ('SAN-EMISSION', 'Dust Emission Source Inspection', 'dust', null, $j$[{"id":"emission","title":"Emission Sources","questions":[{"id":"em1","label":"Spouting / bucket elevator casing sealed (no holes)?","riskLevel":"critical","photoRequired":true},{"id":"em2","label":"Conveyor transfer points, seals, and gaskets intact?","riskLevel":"major"},{"id":"em3","label":"Dust hoods, flanges, and inspection doors secure?","riskLevel":"major"},{"id":"em4","label":"No active dust or grain leakage requiring maintenance?","riskLevel":"critical","autoFail":true}]}]$j$::jsonb, 180),
  ('SAN-BIN-SILO', 'Bin / Silo Sanitation Inspection', 'storage', 'ENTRY INTO BINS, SILOS OR CONFINED SPACES MUST FOLLOW THE FACILITY''S APPLICABLE ENTRY PROCEDURES.', $j$[{"id":"binsilo","title":"Bin / Silo (authorized methods only)","questions":[{"id":"bs1","label":"Inspection method documented (external / camera / opening / authorized entry)?","riskLevel":"critical"},{"id":"bs2","label":"No bridging, mold, or excessive moisture observed?","riskLevel":"major"},{"id":"bs3","label":"No pest evidence or foreign material?","riskLevel":"critical","photoRequired":true},{"id":"bs4","label":"Confined space / LOTO permits followed where entry occurred?","riskLevel":"critical","autoFail":true}]}]$j$::jsonb, 190)
) as v(code, name, category, description, sections, sort_order)
on conflict (code) where organization_id is null do update
set name = excluded.name, category = excluded.category, description = excluded.description, sort_order = excluded.sort_order,
    version = public.forge_sanitation_templates.version + case when public.forge_sanitation_templates.sections = excluded.sections then 0 else 1 end,
    sections = excluded.sections, updated_at = now();

-- ---------------------------------------------------------------------------
-- Setup: profiles, zones, areas and templates
-- ---------------------------------------------------------------------------

-- p_data: { facility_types: [], frameworks: [], dust_threshold_in, dust_unit, independent_verification, notes }
create or replace function public.forge_sanitation_profile_save(p_organization_id uuid, p_actor_user_id uuid, p_location_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_threshold numeric := coalesce(nullif(p_data->>'dust_threshold_in', '')::numeric, 0.125);
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  perform public.forge_sanitation_location_ok(p_organization_id, p_location_id);
  if v_threshold <= 0 or v_threshold > 12 then
    raise exception 'The dust action level must be more than 0 and at most 12 inches.' using errcode = '22023';
  end if;
  insert into public.forge_sanitation_profiles (location_id, organization_id, facility_types, frameworks, dust_threshold_in, dust_unit, independent_verification, notes, updated_by)
  values (
    p_location_id, p_organization_id,
    coalesce((select array_agg(distinct left(btrim(x), 120)) from jsonb_array_elements_text(coalesce(p_data->'facility_types', '[]'::jsonb)) x where btrim(x) <> ''), '{}'),
    coalesce((select array_agg(distinct left(btrim(x), 120)) from jsonb_array_elements_text(coalesce(p_data->'frameworks', '[]'::jsonb)) x where btrim(x) <> ''), '{}'),
    v_threshold,
    case when p_data->>'dust_unit' = 'mm' then 'mm' else 'in' end,
    coalesce((p_data->>'independent_verification')::boolean, true),
    nullif(btrim(coalesce(p_data->>'notes', '')), ''),
    p_actor_user_id
  )
  on conflict (location_id) do update
  set facility_types = excluded.facility_types, frameworks = excluded.frameworks, dust_threshold_in = excluded.dust_threshold_in,
      dust_unit = excluded.dust_unit, independent_verification = excluded.independent_verification, notes = excluded.notes,
      updated_by = excluded.updated_by, updated_at = now();
  perform public.forge_sanitation_log(p_organization_id, 'profile', p_location_id, 'saved', 'Facility profile saved', p_actor_user_id);
end;
$$;

-- p_data: { location_id, code, name, description, sort_order, is_food_contact }
create or replace function public.forge_sanitation_zone_save(p_organization_id uuid, p_actor_user_id uuid, p_zone_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_code text := nullif(btrim(coalesce(p_data->>'code', '')), '');
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if p_zone_id is not null then
    select location_id into v_location from public.forge_sanitation_zones where id = p_zone_id and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'That zone wasn''t found.' using errcode = 'P0002';
    end if;
  end if;
  perform public.forge_sanitation_location_ok(p_organization_id, v_location);
  if nullif(btrim(coalesce(p_data->>'name', '')), '') is null then
    raise exception 'Give the zone a name.' using errcode = '22023';
  end if;
  if v_code is not null and exists (
    select 1 from public.forge_sanitation_zones
    where location_id = v_location and lower(code) = lower(v_code) and archived_at is null and id is distinct from p_zone_id
  ) then
    raise exception 'Another zone at this location already uses the code %.', v_code using errcode = '23505';
  end if;

  if p_zone_id is null then
    insert into public.forge_sanitation_zones (organization_id, location_id, code, name, description, sort_order, is_food_contact, created_by, updated_by)
    values (p_organization_id, v_location, v_code, btrim(p_data->>'name'), nullif(btrim(coalesce(p_data->>'description', '')), ''),
            coalesce(nullif(p_data->>'sort_order', '')::integer, 0), coalesce((p_data->>'is_food_contact')::boolean, false), p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_sanitation_log(p_organization_id, 'zone', v_id, 'created', 'Zone added: ' || btrim(p_data->>'name'), p_actor_user_id);
  else
    update public.forge_sanitation_zones
    set code = v_code, name = btrim(p_data->>'name'), description = nullif(btrim(coalesce(p_data->>'description', '')), ''),
        sort_order = coalesce(nullif(p_data->>'sort_order', '')::integer, 0), is_food_contact = coalesce((p_data->>'is_food_contact')::boolean, false),
        updated_by = p_actor_user_id, updated_at = now()
    where id = p_zone_id
    returning id into v_id;
    perform public.forge_sanitation_log(p_organization_id, 'zone', v_id, 'updated', 'Zone updated', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

-- Adds 1.0's four standard zones (Z1 food contact to Z4 grounds) that a location doesn't have yet. Returns how many.
create or replace function public.forge_sanitation_standard_zones(p_organization_id uuid, p_actor_user_id uuid, p_location_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_added integer;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  perform public.forge_sanitation_location_ok(p_organization_id, p_location_id);
  insert into public.forge_sanitation_zones (organization_id, location_id, code, name, description, sort_order, is_food_contact, created_by, updated_by)
  select p_organization_id, p_location_id, z.code, z.name, z.description, z.sort_order, z.food, p_actor_user_id, p_actor_user_id
  from (values
    ('Z1', 'Zone 1: Direct product / food-contact surfaces', 'Surfaces the product touches: conveyors, spouts, bins, mill rolls, sifters, packaging lines.', 10, true),
    ('Z2', 'Zone 2: Adjacent to product-contact surfaces', 'Close to product contact: equipment frames, housings, control panels, the outside of product lines.', 20, false),
    ('Z3', 'Zone 3: Processing, non-product-contact', 'Further away in processing areas: floors, walls, drains, overhead structures, forklifts.', 30, false),
    ('Z4', 'Zone 4: Warehouses, grounds and exterior', 'Outside processing: warehouses, offices, locker rooms, grounds and the perimeter.', 40, false)
  ) as z(code, name, description, sort_order, food)
  where not exists (
    select 1 from public.forge_sanitation_zones x where x.location_id = p_location_id and lower(x.code) = lower(z.code) and x.archived_at is null
  );
  get diagnostics v_added = row_count;
  if v_added > 0 then
    perform public.forge_sanitation_log(p_organization_id, 'profile', p_location_id, 'standard_zones', 'Standard zones added: ' || v_added, p_actor_user_id);
  end if;
  return v_added;
end;
$$;

create or replace function public.forge_sanitation_zone_archive(p_organization_id uuid, p_actor_user_id uuid, p_zone_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if exists (select 1 from public.forge_sanitation_areas where zone_id = p_zone_id and archived_at is null) then
    raise exception 'Move or archive the areas in this zone first.' using errcode = '23503';
  end if;
  update public.forge_sanitation_zones set archived_at = now(), updated_by = p_actor_user_id, updated_at = now()
  where id = p_zone_id and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'That zone wasn''t found.' using errcode = 'P0002';
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'zone', p_zone_id, 'archived', 'Zone archived', p_actor_user_id);
end;
$$;

-- p_data: { location_id, zone_id, name, area_type, building, floor_area, is_priority, priority_reason, notes }
create or replace function public.forge_sanitation_area_save(p_organization_id uuid, p_actor_user_id uuid, p_area_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_zone uuid := nullif(p_data->>'zone_id', '')::uuid;
  v_priority boolean := coalesce((p_data->>'is_priority')::boolean, false);
  v_type text := coalesce(nullif(p_data->>'area_type', ''), 'area');
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if p_area_id is not null then
    select location_id into v_location from public.forge_sanitation_areas where id = p_area_id and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'That area wasn''t found.' using errcode = 'P0002';
    end if;
  end if;
  perform public.forge_sanitation_location_ok(p_organization_id, v_location);
  if nullif(btrim(coalesce(p_data->>'name', '')), '') is null then
    raise exception 'Give the area a name.' using errcode = '22023';
  end if;
  if v_zone is not null and not exists (select 1 from public.forge_sanitation_zones where id = v_zone and location_id = v_location and archived_at is null) then
    raise exception 'Choose a zone at the same location.' using errcode = '22023';
  end if;
  if v_type not in ('area', 'room', 'line', 'equipment', 'bin_silo', 'pit_tunnel', 'gallery', 'dock', 'warehouse', 'exterior', 'other') then
    v_type := 'area';
  end if;

  if p_area_id is null then
    insert into public.forge_sanitation_areas (organization_id, location_id, zone_id, name, area_type, building, floor_area, is_priority, priority_reason, notes, created_by, updated_by)
    values (p_organization_id, v_location, v_zone, btrim(p_data->>'name'), v_type, nullif(btrim(coalesce(p_data->>'building', '')), ''),
            nullif(btrim(coalesce(p_data->>'floor_area', '')), ''), v_priority,
            case when v_priority then nullif(btrim(coalesce(p_data->>'priority_reason', '')), '') end,
            nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_sanitation_log(p_organization_id, 'area', v_id, 'created', 'Area added: ' || btrim(p_data->>'name'), p_actor_user_id);
  else
    update public.forge_sanitation_areas
    set zone_id = v_zone, name = btrim(p_data->>'name'), area_type = v_type, building = nullif(btrim(coalesce(p_data->>'building', '')), ''),
        floor_area = nullif(btrim(coalesce(p_data->>'floor_area', '')), ''), is_priority = v_priority,
        priority_reason = case when v_priority then nullif(btrim(coalesce(p_data->>'priority_reason', '')), '') end,
        notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''), updated_by = p_actor_user_id, updated_at = now()
    where id = p_area_id
    returning id into v_id;
    perform public.forge_sanitation_log(p_organization_id, 'area', v_id, 'updated', 'Area updated', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

create or replace function public.forge_sanitation_area_archive(p_organization_id uuid, p_actor_user_id uuid, p_area_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if exists (select 1 from public.forge_sanitation_inspections where area_id = p_area_id and status = 'in_progress') then
    raise exception 'Finish or discard the inspections in progress in this area first.' using errcode = '23503';
  end if;
  update public.forge_sanitation_areas set archived_at = now(), updated_by = p_actor_user_id, updated_at = now()
  where id = p_area_id and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'That area wasn''t found.' using errcode = 'P0002';
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'area', p_area_id, 'archived', 'Area archived', p_actor_user_id);
end;
$$;

-- A company checklist. p_data: { code, name, category, description, sections }. Saving a change to the questions
-- makes a new version; inspections already started keep their copy.
create or replace function public.forge_sanitation_template_save(p_organization_id uuid, p_actor_user_id uuid, p_template_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_problem text := public.forge_sanitation_sections_problem(p_data->'sections');
  v_code text := nullif(btrim(coalesce(p_data->>'code', '')), '');
  v_category text := coalesce(nullif(p_data->>'category', ''), 'custom');
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if v_problem is not null then
    raise exception '%', v_problem using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_data->>'name', '')), '') is null then
    raise exception 'Give the checklist a name.' using errcode = '22023';
  end if;
  if v_category not in ('general', 'dust', 'preop', 'gmp', 'pest', 'storage', 'grounds', 'equipment', 'chemical', 'waste', 'sanitary', 'verification', 'spill', 'audit', 'custom') then
    raise exception 'Choose a category for the checklist.' using errcode = '22023';
  end if;
  if p_template_id is not null and not exists (
    select 1 from public.forge_sanitation_templates where id = p_template_id and organization_id = p_organization_id and archived_at is null
  ) then
    raise exception 'Only the company''s own checklists can be changed. Copy a built-in checklist to change it.' using errcode = 'P0002';
  end if;
  if v_code is not null and exists (
    select 1 from public.forge_sanitation_templates
    where organization_id = p_organization_id and lower(code) = lower(v_code) and archived_at is null and id is distinct from p_template_id
  ) then
    raise exception 'Another checklist already uses the code %.', v_code using errcode = '23505';
  end if;

  if p_template_id is null then
    insert into public.forge_sanitation_templates (organization_id, code, name, category, description, sections, copied_from_id, created_by, updated_by)
    values (p_organization_id, v_code, btrim(p_data->>'name'), v_category, nullif(btrim(coalesce(p_data->>'description', '')), ''), p_data->'sections',
            (select id from public.forge_sanitation_templates where id = nullif(p_data->>'copied_from_id', '')::uuid and (organization_id is null or organization_id = p_organization_id)),
            p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_sanitation_log(p_organization_id, 'template', v_id, 'created', 'Checklist created: ' || btrim(p_data->>'name'), p_actor_user_id);
  else
    update public.forge_sanitation_templates
    set code = v_code, name = btrim(p_data->>'name'), category = v_category, description = nullif(btrim(coalesce(p_data->>'description', '')), ''),
        version = version + case when sections = p_data->'sections' then 0 else 1 end,
        sections = p_data->'sections', updated_by = p_actor_user_id, updated_at = now()
    where id = p_template_id
    returning id into v_id;
    perform public.forge_sanitation_log(p_organization_id, 'template', v_id, 'updated', 'Checklist updated', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

create or replace function public.forge_sanitation_template_archive(p_organization_id uuid, p_actor_user_id uuid, p_template_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  update public.forge_sanitation_templates set archived_at = now(), updated_by = p_actor_user_id, updated_at = now()
  where id = p_template_id and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'Only the company''s own checklists can be archived.' using errcode = 'P0002';
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'template', p_template_id, 'archived', 'Checklist archived', p_actor_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Inspections
-- ---------------------------------------------------------------------------

-- Checks responses against an inspection's checklist and returns them cleaned:
-- { [question id]: { answer: pass|fail|na|'', notes, photos: [paths under <org>/inspections/<id>/] } }.
create or replace function public.forge_sanitation_clean_responses(p_inspection public.forge_sanitation_inspections, p_responses jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_ids text[];
  v_key text;
  v_value jsonb;
  v_out jsonb := '{}'::jsonb;
  v_answer text;
  v_entry jsonb;
  v_photo text;
  v_prefix text := p_inspection.organization_id || '/inspections/' || p_inspection.id || '/';
begin
  if p_responses is null then
    return '{}'::jsonb;
  end if;
  if jsonb_typeof(p_responses) <> 'object' then
    raise exception 'The answers could not be read.' using errcode = '22023';
  end if;
  select array_agg(q->>'id') into v_ids
  from jsonb_array_elements(p_inspection.sections) s, jsonb_array_elements(s->'questions') q;

  for v_key, v_value in select key, value from jsonb_each(p_responses) loop
    if not (v_key = any (coalesce(v_ids, '{}'))) then
      raise exception 'An answer was sent for a question that is not on this checklist.' using errcode = '22023';
    end if;
    if jsonb_typeof(v_value) <> 'object' then
      raise exception 'The answers could not be read.' using errcode = '22023';
    end if;
    v_answer := lower(coalesce(v_value->>'answer', ''));
    if v_answer not in ('pass', 'fail', 'na', '') then
      raise exception 'Answers are pass, fail or N/A.' using errcode = '22023';
    end if;
    if char_length(coalesce(v_value->>'notes', '')) > 2000 then
      raise exception 'Notes can be up to 2,000 characters.' using errcode = '22023';
    end if;
    v_entry := jsonb_build_object('answer', v_answer, 'notes', coalesce(v_value->>'notes', ''));
    if v_value ? 'photos' then
      if jsonb_typeof(v_value->'photos') <> 'array' or jsonb_array_length(v_value->'photos') > 10 then
        raise exception 'Each question can have up to 10 photos.' using errcode = '22023';
      end if;
      for v_photo in select jsonb_array_elements_text(v_value->'photos') loop
        if left(v_photo, char_length(v_prefix)) <> v_prefix or v_photo like '%..%' then
          raise exception 'A photo does not belong to this inspection.' using errcode = '22023';
        end if;
      end loop;
      v_entry := v_entry || jsonb_build_object('photos', v_value->'photos');
    end if;
    v_out := v_out || jsonb_build_object(v_key, v_entry);
  end loop;
  return v_out;
end;
$$;

-- p_data: { location_id, area_id, template_id, title, shift, product_line, production_order, offline_client_id }.
-- The same offline_client_id returns the inspection already started with it.
create or replace function public.forge_sanitation_inspection_start(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_area public.forge_sanitation_areas;
  v_template public.forge_sanitation_templates;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_client text := nullif(btrim(coalesce(p_data->>'offline_client_id', '')), '');
  v_title text := nullif(btrim(coalesce(p_data->>'title', '')), '');
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if v_client is not null then
    select id into v_id from public.forge_sanitation_inspections where organization_id = p_organization_id and offline_client_id = v_client;
    if found then
      return v_id;
    end if;
  end if;

  if nullif(p_data->>'area_id', '') is not null then
    select * into v_area from public.forge_sanitation_areas where id = (p_data->>'area_id')::uuid and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'That area wasn''t found.' using errcode = 'P0002';
    end if;
    v_location := v_area.location_id;
  end if;
  perform public.forge_sanitation_location_ok(p_organization_id, v_location);

  select * into v_template from public.forge_sanitation_templates
  where id = nullif(p_data->>'template_id', '')::uuid and (organization_id is null or organization_id = p_organization_id) and archived_at is null;
  if not found then
    raise exception 'Choose a checklist.' using errcode = '22023';
  end if;

  insert into public.forge_sanitation_inspections (
    organization_id, inspection_number, location_id, area_id, zone_id, template_id, template_name, template_version, category, sections,
    title, is_preop, shift, product_line, production_order, inspector_user_id, offline_client_id
  ) values (
    p_organization_id, public.forge_sanitation_next_number(p_organization_id, 'SAN'), v_location, v_area.id, v_area.zone_id, v_template.id,
    v_template.name, v_template.version, v_template.category, v_template.sections,
    left(coalesce(v_title, v_template.name || coalesce(': ' || v_area.name, '')), 300),
    v_template.category = 'preop',
    left(nullif(btrim(coalesce(p_data->>'shift', '')), ''), 60),
    left(nullif(btrim(coalesce(p_data->>'product_line', '')), ''), 200),
    left(nullif(btrim(coalesce(p_data->>'production_order', '')), ''), 120),
    p_actor_user_id, v_client
  ) returning id into v_id;
  perform public.forge_sanitation_log(p_organization_id, 'inspection', v_id, 'started', 'Inspection started: ' || v_template.name, p_actor_user_id);
  return v_id;
end;
$$;

-- Saves answers while the inspection is in progress. Questions not sent keep their answers, and an answer sent without
-- photos keeps the photos already saved.
create or replace function public.forge_sanitation_inspection_save(p_organization_id uuid, p_actor_user_id uuid, p_inspection_id uuid, p_responses jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_sanitation_inspections;
  v_clean jsonb;
  v_key text;
  v_value jsonb;
  v_merged jsonb;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into v from public.forge_sanitation_inspections where id = p_inspection_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That inspection wasn''t found.' using errcode = 'P0002';
  end if;
  if v.status <> 'in_progress' then
    raise exception 'This inspection is % and can''t be changed.', replace(v.status, '_', ' ') using errcode = '55000';
  end if;
  v_clean := public.forge_sanitation_clean_responses(v, p_responses);
  v_merged := v.responses;
  for v_key, v_value in select key, value from jsonb_each(v_clean) loop
    v_merged := v_merged || jsonb_build_object(v_key, coalesce(v_merged->v_key, '{}'::jsonb) || v_value);
  end loop;
  update public.forge_sanitation_inspections set responses = v_merged, updated_at = now() where id = v.id;
end;
$$;

-- Completes an inspection: saves the last answers, requires every question answered, notes on every failure and the
-- inspector's signature ({ kind: drawn|typed, value, name }), scores it and records a finding for each failed
-- question. Returns { score, compliance_status, findings: [{ id, finding_number, severity, title }] }.
-- p_data: { responses, signature, notes }
create or replace function public.forge_sanitation_inspection_complete(p_organization_id uuid, p_actor_user_id uuid, p_inspection_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_sanitation_inspections;
  v_result jsonb;
  v_sig jsonb := p_data->'signature';
  f jsonb;
  v_count integer;
  v_finding uuid;
  v_number text;
  v_findings jsonb := '[]'::jsonb;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if p_data ? 'responses' then
    perform public.forge_sanitation_inspection_save(p_organization_id, p_actor_user_id, p_inspection_id, p_data->'responses');
  end if;
  select * into v from public.forge_sanitation_inspections where id = p_inspection_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That inspection wasn''t found.' using errcode = 'P0002';
  end if;
  if v.status <> 'in_progress' then
    raise exception 'This inspection is % and can''t be changed.', replace(v.status, '_', ' ') using errcode = '55000';
  end if;

  v_result := public.forge_sanitation_score(v.sections, v.responses, v.is_preop);
  if jsonb_array_length(v_result->'unanswered') > 0 then
    raise exception 'Answer every question before completing (% left).', jsonb_array_length(v_result->'unanswered') using errcode = '22023';
  end if;
  if jsonb_array_length(v_result->'no_notes') > 0 then
    raise exception 'Add notes to every failed question (% without).', jsonb_array_length(v_result->'no_notes') using errcode = '22023';
  end if;
  if v_sig is null or jsonb_typeof(v_sig) <> 'object' or coalesce(v_sig->>'kind', '') not in ('drawn', 'typed')
     or char_length(btrim(coalesce(v_sig->>'name', ''))) not between 1 and 200
     or (v_sig->>'kind' = 'drawn' and (coalesce(v_sig->>'value', '') not like 'data:image/png;base64,%' or char_length(v_sig->>'value') > 400000)) then
    raise exception 'The inspector must sign: draw a signature or type their name.' using errcode = '22023';
  end if;

  for f in select value from jsonb_array_elements(v_result->'failed') loop
    v_count := public.forge_sanitation_recurrence(p_organization_id, v.area_id, f->>'question_key', v.category);
    v_number := public.forge_sanitation_next_number(p_organization_id, 'FND');
    insert into public.forge_sanitation_findings (
      organization_id, finding_number, location_id, area_id, zone_id, inspection_id, question_key, category, title, description, severity,
      regulation_refs, photos, recurrence_count, is_recurring, stop_work, product_hold, reported_by
    ) values (
      p_organization_id, v_number, v.location_id, v.area_id, v.zone_id, v.id, f->>'question_key', v.category, left(f->>'label', 300), f->>'notes', f->>'severity',
      case when f->>'regulation' is null then '{}' else array[f->>'regulation'] end,
      coalesce((select array_agg(x) from jsonb_array_elements_text(f->'photos') x), '{}'),
      v_count, v_count >= 2,
      v.is_preop and f->>'severity' = 'critical', v.is_preop and f->>'severity' = 'critical',
      p_actor_user_id
    ) returning id into v_finding;
    v_findings := v_findings || jsonb_build_object('id', v_finding, 'finding_number', v_number, 'severity', f->>'severity', 'title', left(f->>'label', 300), 'recurrence_count', v_count);
  end loop;

  update public.forge_sanitation_inspections
  set status = 'completed', completed_at = now(), compliance_status = v_result->>'compliance_status', score_percent = (v_result->>'score')::numeric,
      severity_max = v_result->>'severity_max', failed_count = jsonb_array_length(v_result->'failed'),
      signature = jsonb_build_object('kind', v_sig->>'kind', 'name', btrim(v_sig->>'name'), 'value', case when v_sig->>'kind' = 'drawn' then v_sig->>'value' end, 'signed_at', now(), 'user_id', p_actor_user_id),
      notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''), updated_at = now()
  where id = v.id;
  perform public.forge_sanitation_log(p_organization_id, 'inspection', v.id, 'completed',
    format('Completed: %s, score %s%%, %s finding(s)', replace(v_result->>'compliance_status', '_', ' '), v_result->>'score', jsonb_array_length(v_findings)), p_actor_user_id);

  return jsonb_build_object('score', (v_result->>'score')::numeric, 'compliance_status', v_result->>'compliance_status', 'findings', v_findings);
end;
$$;

create or replace function public.forge_sanitation_inspection_discard(p_organization_id uuid, p_actor_user_id uuid, p_inspection_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Say why the inspection is being discarded.' using errcode = '22023';
  end if;
  update public.forge_sanitation_inspections
  set status = 'discarded', discarded_at = now(), discarded_by = p_actor_user_id, discard_reason = left(btrim(p_reason), 500), updated_at = now()
  where id = p_inspection_id and organization_id = p_organization_id and status = 'in_progress';
  if not found then
    raise exception 'Only an inspection in progress can be discarded.' using errcode = '55000';
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'inspection', p_inspection_id, 'discarded', 'Discarded: ' || left(btrim(p_reason), 500), p_actor_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Findings
-- ---------------------------------------------------------------------------

-- A finding recorded by hand. p_data: { location_id, area_id, category, title, description, severity, regulation, stop_work, product_hold }
create or replace function public.forge_sanitation_finding_create(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_area public.forge_sanitation_areas;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_category text := lower(coalesce(nullif(btrim(p_data->>'category'), ''), 'general'));
  v_severity text := coalesce(nullif(p_data->>'severity', ''), 'minor');
  v_count integer;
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
  end if;
  perform public.forge_sanitation_location_ok(p_organization_id, v_location);
  if nullif(btrim(coalesce(p_data->>'title', '')), '') is null then
    raise exception 'Describe the finding in a title.' using errcode = '22023';
  end if;
  if v_severity not in ('critical', 'major', 'minor', 'observation') then
    raise exception 'Severity is critical, major, minor or observation.' using errcode = '22023';
  end if;
  v_count := public.forge_sanitation_recurrence(p_organization_id, v_area.id, null, left(v_category, 40));
  v_number := public.forge_sanitation_next_number(p_organization_id, 'FND');
  insert into public.forge_sanitation_findings (
    organization_id, finding_number, location_id, area_id, zone_id, category, title, description, severity, regulation_refs,
    recurrence_count, is_recurring, stop_work, product_hold, reported_by
  ) values (
    p_organization_id, v_number, v_location, v_area.id, v_area.zone_id, left(v_category, 40), left(btrim(p_data->>'title'), 300),
    nullif(btrim(coalesce(p_data->>'description', '')), ''), v_severity,
    case when nullif(btrim(coalesce(p_data->>'regulation', '')), '') is null then '{}' else array[left(btrim(p_data->>'regulation'), 200)] end,
    v_count, v_count >= 2, coalesce((p_data->>'stop_work')::boolean, false), coalesce((p_data->>'product_hold')::boolean, false), p_actor_user_id
  ) returning id into v_id;
  perform public.forge_sanitation_log(p_organization_id, 'finding', v_id, 'created', 'Finding recorded: ' || left(btrim(p_data->>'title'), 300), p_actor_user_id);
  return jsonb_build_object('id', v_id, 'finding_number', v_number, 'severity', v_severity, 'recurrence_count', v_count);
end;
$$;

-- open -> in_progress -> closed (with a note); a closed finding can be reopened (with a note).
create or replace function public.forge_sanitation_finding_status(p_organization_id uuid, p_actor_user_id uuid, p_finding_id uuid, p_status text, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_sanitation_findings;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into v from public.forge_sanitation_findings where id = p_finding_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'That finding wasn''t found.' using errcode = 'P0002';
  end if;
  if char_length(coalesce(v_note, '')) > 2000 then
    raise exception 'The note can be up to 2,000 characters.' using errcode = '22023';
  end if;
  if p_status = 'in_progress' and v.status = 'open' then
    update public.forge_sanitation_findings set status = 'in_progress', updated_at = now() where id = v.id;
  elsif p_status = 'closed' and v.status in ('open', 'in_progress') then
    if v_note is null then
      raise exception 'Say how the finding was corrected.' using errcode = '22023';
    end if;
    update public.forge_sanitation_findings set status = 'closed', close_note = v_note, closed_at = now(), closed_by = p_actor_user_id, updated_at = now() where id = v.id;
  elsif p_status = 'open' and v.status = 'closed' then
    if v_note is null then
      raise exception 'Say why the finding is being reopened.' using errcode = '22023';
    end if;
    update public.forge_sanitation_findings set status = 'open', close_note = null, closed_at = null, closed_by = null, updated_at = now() where id = v.id;
  else
    raise exception 'A % finding can''t be moved to %.', replace(v.status, '_', ' '), replace(coalesce(p_status, ''), '_', ' ') using errcode = '55000';
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'finding', v.id, p_status,
    case p_status when 'in_progress' then 'Correction started' when 'closed' then 'Closed: ' || v_note else 'Reopened: ' || v_note end, p_actor_user_id);
end;
$$;

create or replace function public.forge_sanitation_link_capa(p_organization_id uuid, p_actor_user_id uuid, p_finding_id uuid, p_capa_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  update public.forge_sanitation_findings set capa_id = p_capa_id, updated_at = now()
  where id = p_finding_id and organization_id = p_organization_id;
  if not found then
    raise exception 'That finding wasn''t found.' using errcode = 'P0002';
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'finding', p_finding_id, 'capa_linked', 'Corrective action opened', p_actor_user_id, jsonb_build_object('capa_id', p_capa_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- Dust measurements
-- ---------------------------------------------------------------------------

-- p_data: { location_id, area_id, inspection_id, surface, measurement_point, depth, unit (in|mm), method, is_priority,
--           measured_at, comments, photos, remeasurement_of_id }.
-- An area marked as a priority housekeeping area is always measured as one. Over the location's action level (1/8 in
-- by default) in a priority area, a critical finding is recorded (OSHA 29 CFR 1910.272(j)(2)).
-- Returns { id, measurement_number, depth_in, threshold_in, exceeds, finding_id, finding_number }.
create or replace function public.forge_sanitation_dust_record(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_area public.forge_sanitation_areas;
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_inspection public.forge_sanitation_inspections;
  v_profile public.forge_sanitation_profiles;
  v_depth numeric;
  v_unit text := case when p_data->>'unit' = 'mm' then 'mm' else 'in' end;
  v_depth_in numeric;
  v_priority boolean := coalesce((p_data->>'is_priority')::boolean, false);
  v_exceeds boolean;
  v_id uuid;
  v_number text;
  v_finding uuid;
  v_finding_number text;
  v_count integer;
  v_photo text;
  v_photos text[] := '{}';
  v_where text;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  begin
    v_depth := (p_data->>'depth')::numeric;
  exception when others then
    v_depth := null;
  end;
  if v_depth is null or v_depth < 0 or v_depth > 1000 then
    raise exception 'Enter the dust depth as a number of 0 or more.' using errcode = '22023';
  end if;
  if nullif(p_data->>'area_id', '') is not null then
    select * into v_area from public.forge_sanitation_areas where id = (p_data->>'area_id')::uuid and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'That area wasn''t found.' using errcode = 'P0002';
    end if;
    v_location := v_area.location_id;
    v_priority := v_priority or v_area.is_priority;
  end if;
  if nullif(p_data->>'inspection_id', '') is not null then
    select * into v_inspection from public.forge_sanitation_inspections where id = (p_data->>'inspection_id')::uuid and organization_id = p_organization_id;
    if not found or v_inspection.status <> 'in_progress' then
      raise exception 'Dust can be added only to an inspection in progress.' using errcode = '55000';
    end if;
    if v_location is null then
      v_location := v_inspection.location_id;
    elsif v_location <> v_inspection.location_id then
      raise exception 'The area must be at the inspection''s location.' using errcode = '22023';
    end if;
  end if;
  perform public.forge_sanitation_location_ok(p_organization_id, v_location);
  if nullif(p_data->>'remeasurement_of_id', '') is not null and not exists (
    select 1 from public.forge_sanitation_dust where id = (p_data->>'remeasurement_of_id')::uuid and organization_id = p_organization_id
  ) then
    raise exception 'The earlier measurement wasn''t found.' using errcode = 'P0002';
  end if;
  if jsonb_typeof(p_data->'photos') = 'array' then
    if jsonb_array_length(p_data->'photos') > 10 then
      raise exception 'Up to 10 photos.' using errcode = '22023';
    end if;
    for v_photo in select jsonb_array_elements_text(p_data->'photos') loop
      if left(v_photo, char_length(p_organization_id::text || '/dust/')) <> p_organization_id::text || '/dust/' or v_photo like '%..%' then
        raise exception 'A photo does not belong to this measurement.' using errcode = '22023';
      end if;
      v_photos := v_photos || v_photo;
    end loop;
  end if;

  v_profile := public.forge_sanitation_profile_for(p_organization_id, v_location);
  v_depth_in := round(case when v_unit = 'mm' then v_depth / 25.4 else v_depth end, 4);
  v_exceeds := v_priority and v_depth_in > v_profile.dust_threshold_in;
  v_number := public.forge_sanitation_next_number(p_organization_id, 'DUST');

  insert into public.forge_sanitation_dust (
    organization_id, measurement_number, location_id, area_id, inspection_id, surface, measurement_point, depth, unit, depth_in, method,
    is_priority, threshold_in, exceeds, measured_by, measured_at, photos, comments, remeasurement_of_id
  ) values (
    p_organization_id, v_number, v_location, v_area.id, v_inspection.id,
    left(nullif(btrim(coalesce(p_data->>'surface', '')), ''), 200), left(nullif(btrim(coalesce(p_data->>'measurement_point', '')), ''), 300),
    v_depth, v_unit, v_depth_in, left(nullif(btrim(coalesce(p_data->>'method', '')), ''), 120),
    v_priority, v_profile.dust_threshold_in, v_exceeds, p_actor_user_id,
    least(now(), coalesce(nullif(p_data->>'measured_at', '')::timestamptz, now())), v_photos,
    left(nullif(btrim(coalesce(p_data->>'comments', '')), ''), 2000), nullif(p_data->>'remeasurement_of_id', '')::uuid
  ) returning id into v_id;

  if v_exceeds then
    v_where := concat_ws(', ', v_area.name, nullif(btrim(coalesce(p_data->>'surface', '')), ''), nullif(btrim(coalesce(p_data->>'measurement_point', '')), ''));
    v_count := public.forge_sanitation_recurrence(p_organization_id, v_area.id, null, 'dust');
    v_finding_number := public.forge_sanitation_next_number(p_organization_id, 'FND');
    insert into public.forge_sanitation_findings (
      organization_id, finding_number, location_id, area_id, zone_id, inspection_id, dust_id, category, title, description, severity,
      regulation_refs, photos, recurrence_count, is_recurring, reported_by
    ) values (
      p_organization_id, v_finding_number, v_location, v_area.id, v_area.zone_id, v_inspection.id, v_id, 'dust',
      'Dust over the action level in a priority housekeeping area',
      format('%s measured %s %s (%s in), over the %s in action level%s.', v_number, trim_scale(v_depth), v_unit, trim_scale(v_depth_in),
             trim_scale(v_profile.dust_threshold_in), case when v_where <> '' then ' at ' || v_where else '' end),
      'critical', array['OSHA 29 CFR 1910.272(j)(2)'], v_photos, v_count, v_count >= 2, p_actor_user_id
    ) returning id into v_finding;
    update public.forge_sanitation_dust set finding_id = v_finding where id = v_id;
  end if;
  perform public.forge_sanitation_log(p_organization_id, 'dust', v_id, 'recorded',
    format('%s: %s %s%s', v_number, trim_scale(v_depth), v_unit, case when v_exceeds then ', over the action level' else '' end), p_actor_user_id);

  return jsonb_build_object('id', v_id, 'measurement_number', v_number, 'depth_in', v_depth_in, 'threshold_in', v_profile.dust_threshold_in,
    'exceeds', v_exceeds, 'finding_id', v_finding, 'finding_number', v_finding_number);
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

create or replace function public.forge_sanitation_workflow_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('forge.sanitation_workflow', true), '') <> 'on' and pg_trigger_depth() <= 1 then
    raise exception 'Sanitation records change only through the Sanitation workflow.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

-- Completed and discarded inspections, dust measurements and the activity log are kept as recorded.
-- Fields are read through jsonb: not every table has every column.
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
  if tg_table_name = 'forge_sanitation_activity' then
    raise exception 'The sanitation activity log is kept as recorded.' using errcode = '42501';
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
  foreach v_t in array array['forge_sanitation_counters','forge_sanitation_profiles','forge_sanitation_zones','forge_sanitation_areas',
    'forge_sanitation_templates','forge_sanitation_inspections','forge_sanitation_dust','forge_sanitation_findings','forge_sanitation_activity']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_workflow', v_t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_sanitation_workflow_guard()', v_t || '_workflow', v_t);
  end loop;
  foreach v_t in array array['forge_sanitation_inspections','forge_sanitation_dust','forge_sanitation_findings','forge_sanitation_activity']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_record', v_t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.forge_sanitation_record_guard()', v_t || '_record', v_t);
  end loop;
  foreach v_t in array array['forge_sanitation_profiles','forge_sanitation_zones','forge_sanitation_areas','forge_sanitation_templates',
    'forge_sanitation_inspections','forge_sanitation_dust','forge_sanitation_findings']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_company', v_t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_sanitation_company_guard()', v_t || '_company', v_t);
  end loop;
end;
$$;

-- Inspection and dust photos.
insert into storage.buckets (id, name, public, file_size_limit)
values ('forge-sanitation', 'forge-sanitation', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

do $$
declare
  v_t text;
  v_fn text;
begin
  foreach v_t in array array['forge_sanitation_counters','forge_sanitation_profiles','forge_sanitation_zones','forge_sanitation_areas',
    'forge_sanitation_templates','forge_sanitation_inspections','forge_sanitation_dust','forge_sanitation_findings','forge_sanitation_activity']
  loop
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on public.%I from anon, authenticated', v_t);
    execute format('grant all on public.%I to service_role', v_t);
  end loop;
  foreach v_fn in array array[
    'forge_sanitation_today(uuid)',
    'forge_sanitation_next_number(uuid, text)',
    'forge_sanitation_log(uuid, text, uuid, text, text, uuid, jsonb)',
    'forge_sanitation_location_ok(uuid, uuid)',
    'forge_sanitation_profile_for(uuid, uuid)',
    'forge_sanitation_sections_problem(jsonb)',
    'forge_sanitation_score(jsonb, jsonb, boolean)',
    'forge_sanitation_recurrence(uuid, uuid, text, text)',
    'forge_sanitation_profile_save(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_zone_save(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_standard_zones(uuid, uuid, uuid)',
    'forge_sanitation_zone_archive(uuid, uuid, uuid)',
    'forge_sanitation_area_save(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_area_archive(uuid, uuid, uuid)',
    'forge_sanitation_template_save(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_template_archive(uuid, uuid, uuid)',
    'forge_sanitation_clean_responses(public.forge_sanitation_inspections, jsonb)',
    'forge_sanitation_inspection_start(uuid, uuid, jsonb)',
    'forge_sanitation_inspection_save(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_inspection_complete(uuid, uuid, uuid, jsonb)',
    'forge_sanitation_inspection_discard(uuid, uuid, uuid, text)',
    'forge_sanitation_finding_create(uuid, uuid, jsonb)',
    'forge_sanitation_finding_status(uuid, uuid, uuid, text, text)',
    'forge_sanitation_link_capa(uuid, uuid, uuid, uuid)',
    'forge_sanitation_dust_record(uuid, uuid, jsonb)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_sanitation_workflow_guard() from public, anon, authenticated;
revoke all on function public.forge_sanitation_record_guard() from public, anon, authenticated;
revoke all on function public.forge_sanitation_company_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('sanitation.view', 'grain_sanitation', 'View Sanitation', 'See sanitation zones, areas, checklists, inspections, findings and dust measurements.', 'Sanitation', 'view', true, true, 'location', false, false, true, 'normal', 10),
  ('sanitation.inspect', 'grain_sanitation', 'Inspect Sanitation', 'Run sanitation inspections, record findings and dust measurements, and work findings through to closed.', 'Sanitation', 'inspect', true, true, 'location', false, false, true, 'normal', 20),
  ('sanitation.manage', 'grain_sanitation', 'Manage Sanitation', 'Set up facility profiles, zones and areas. At company-wide scope, also the company''s checklists.', 'Sanitation', 'manage', true, true, 'location', true, false, true, 'sensitive', 30)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('read-only', 'sanitation.view', 'organization'),
  ('supervisor', 'sanitation.view', 'location'),
  ('supervisor', 'sanitation.inspect', 'location'),
  ('safety-manager', 'sanitation.view', 'organization'),
  ('safety-manager', 'sanitation.inspect', 'organization'),
  ('safety-manager', 'sanitation.manage', 'organization'),
  ('company-admin', 'sanitation.view', 'organization'),
  ('company-admin', 'sanitation.inspect', 'organization'),
  ('company-admin', 'sanitation.manage', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'sanitation.view', 'organization'),
  ('supervisor', 'sanitation.view', 'location'),
  ('supervisor', 'sanitation.inspect', 'location'),
  ('location-administrator', 'sanitation.view', 'location'),
  ('location-administrator', 'sanitation.inspect', 'location'),
  ('location-administrator', 'sanitation.manage', 'location'),
  ('company-administrator', 'sanitation.view', 'organization'),
  ('company-administrator', 'sanitation.inspect', 'organization'),
  ('company-administrator', 'sanitation.manage', 'organization'),
  ('company-owner', 'sanitation.view', 'organization'),
  ('company-owner', 'sanitation.inspect', 'organization'),
  ('company-owner', 'sanitation.manage', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
